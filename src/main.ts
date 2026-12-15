import {
	InstanceBase,
	InstanceStatus,
	type DropdownChoice,
	type SomeCompanionConfigField,
} from '@companion-module/base'
import { UpdateActions, type ActionsSchema } from './actions.js'
import { AirtableClient, AirtableError, parseBaseId, type AirtableRecord, type AirtableTable } from './airtable.js'
import { GetConfigFields, parseWatchList, type ModuleConfig, type ModuleSecrets, type WatchedTable } from './config.js'
import { UpdateFeedbacks, type FeedbacksSchema } from './feedbacks.js'
import type { WatchedRecordSelectorOptions } from './options.js'
import { UpdatePresets } from './presets.js'
import {
	buildRecordVariables,
	collectFieldNames,
	diffVariableValues,
	fieldEqualsFormula,
	formatFieldValue,
} from './records.js'
import { UpgradeScripts } from './upgrades.js'
import { UpdateVariableDefinitions, type VariablesSchema } from './variables.js'

const START_RETRY_MS = 10_000
const SCHEMA_REFRESH_MS = 60_000

export type ModuleSchema = {
	config: ModuleConfig
	secrets: ModuleSecrets
	actions: ActionsSchema
	feedbacks: FeedbacksSchema
	variables: VariablesSchema
}

export { UpgradeScripts }

export default class ModuleInstance extends InstanceBase<ModuleSchema> {
	config!: ModuleConfig
	#client: AirtableClient | undefined
	#tables: AirtableTable[] = []
	#tablesJson = ''
	#schemaReadable: boolean | undefined
	#schemaTimer: NodeJS.Timeout | undefined
	#watched: WatchedTable[] = []
	/** Last records read per watched table, as JSON to spot changes */
	#watchedRecords = new Map<string, { records: AirtableRecord[]; json: string }>()
	#recordVariables: Record<string, string> = {}
	#variableValues: Record<string, string | number | boolean> = {}
	#pollTimer: NodeJS.Timeout | undefined
	#pollRunning = false
	#pollAgain = false
	#status: { status: InstanceStatus; message: string | null } | undefined
	#fieldLocks = new Map<string, Promise<unknown>>()
	#fullTables = new Set<string>()

	async init(config: ModuleConfig, _isFirstInit: boolean, secrets: ModuleSecrets): Promise<void> {
		await this.configUpdated(config, secrets)
	}

	async destroy(): Promise<void> {
		this.#teardown()
	}

	async configUpdated(config: ModuleConfig, secrets: ModuleSecrets): Promise<void> {
		this.#teardown()
		this.config = config
		this.#tables = []
		this.#tablesJson = ''
		this.#schemaReadable = undefined
		this.#watched = parseWatchList(config.watchTables)
		this.#watchedRecords.clear()
		this.#fullTables.clear()
		this.#recordVariables = {}
		this.#variableValues = {}

		this.updateDefinitions()
		this.setVariableValues({ last_updated: '' })

		const baseId = parseBaseId(config.baseId)
		if (!secrets?.token) {
			this.#setStatus(InstanceStatus.BadConfig, 'Enter a personal access token')
			return
		}
		if (!baseId) {
			this.#setStatus(InstanceStatus.BadConfig, 'Enter a base ID (starts with "app")')
			return
		}

		this.#setStatus(InstanceStatus.Connecting)
		this.#client = new AirtableClient(secrets.token, baseId)
		void this.#start(this.#client)
	}

	getConfigFields(): SomeCompanionConfigField[] {
		return GetConfigFields()
	}

	updateDefinitions(): void {
		UpdateActions(this)
		UpdateFeedbacks(this)
		UpdatePresets(this)
		UpdateVariableDefinitions(this, this.#recordVariables)
	}

	get client(): AirtableClient {
		if (!this.#client) throw new Error('Airtable is not configured')
		return this.#client
	}

	get watchedTables(): WatchedTable[] {
		return this.#watched
	}

	tableChoices(): DropdownChoice<string>[] {
		const choices = this.#tables.map((t) => ({ id: t.name, label: t.name }))
		for (const { table } of [...this.#watched].reverse()) {
			if (!this.#findTable(table)) choices.unshift({ id: table, label: table })
		}
		return choices
	}

	defaultTable(): string {
		return this.#watched[0]?.table ?? this.#tables[0]?.name ?? ''
	}

	findWatchedRecord(table: string, options: WatchedRecordSelectorOptions): AirtableRecord | undefined {
		const records = this.#watchedRecordsFor(table)
		if (!records) return undefined
		switch (options.recordBy) {
			case 'row':
				return records[Math.round(options.row) - 1]
			case 'id':
				return records.find((r) => r.id === options.recordId.trim())
			case 'field': {
				const target = options.matchValue.trim().toLowerCase()
				return records.find((r) => formatFieldValue(r.fields[options.matchField.trim()]).toLowerCase() === target)
			}
		}
	}

	/** Resolve a record selector to a record ID, searching the table for field matches. */
	async resolveRecordId(
		table: string,
		options: Omit<WatchedRecordSelectorOptions, 'row'> & { row?: number },
		signal: AbortSignal,
	): Promise<string> {
		if (options.recordBy === 'id') {
			const id = options.recordId.trim()
			if (!id) throw new Error('No record ID given')
			return id
		}
		if (options.recordBy === 'row') {
			const record = this.findWatchedRecord(table, { ...options, row: options.row ?? 1 })
			if (!record) throw new Error(`Row ${options.row} of "${table}" is not being watched`)
			return record.id
		}
		const field = options.matchField.trim()
		if (!field) throw new Error('No match field given')
		const formula = fieldEqualsFormula(field, options.matchValue.trim(), this.fieldType(table, field))
		const record = await this.client.findRecord(table, formula, signal)
		if (!record) throw new Error(`No record in "${table}" where ${field} = "${options.matchValue}"`)
		return record.id
	}

	/** Run an Airtable call from an action, reporting failures in the log and status. */
	async runAction<T>(description: string, table: string, fn: () => Promise<T>): Promise<T> {
		try {
			const result = await fn()
			if (this.#isWatchedTable(table)) this.refresh()
			return result
		} catch (e) {
			this.log('error', `${description} failed: ${errorMessage(e)}`)
			// A missing record or bad option is the action's problem; only a rejected token affects the connection
			if (e instanceof AirtableError && e.isAuth)
				this.#setStatus(InstanceStatus.AuthenticationFailure, 'Token rejected')
			throw e
		}
	}

	/**
	 * Run a read-then-write of one field after any other running on the same field, so that
	 * presses in quick succession each see the previous result instead of the same old value.
	 */
	async withFieldLock<T>(table: string, recordId: string, field: string, fn: () => Promise<T>): Promise<T> {
		const key = JSON.stringify([this.#findTable(table)?.id ?? table, recordId, field])
		const previous = this.#fieldLocks.get(key) ?? Promise.resolve()
		const run = previous.then(fn, fn)
		const settled = run.catch(() => undefined)
		this.#fieldLocks.set(key, settled)
		void settled.then(() => {
			if (this.#fieldLocks.get(key) === settled) this.#fieldLocks.delete(key)
		})
		return run
	}

	/** Poll the watched tables now, or as soon as the running poll finishes. */
	refresh(): void {
		if (!this.#client || this.#watched.length === 0) return
		if (this.#pollRunning) {
			this.#pollAgain = true
			return
		}
		clearTimeout(this.#pollTimer)
		void this.#poll(this.#client)
	}

	#isWatchedTable(table: string): boolean {
		return this.#watchedRecordsFor(table) !== undefined
	}

	/** The Airtable type of a field, if the token can read schemas. */
	fieldType(table: string, field: string): string | null {
		return this.#findTable(table)?.fields.find((f) => f.name === field)?.type ?? null
	}

	/** The schema of a table given by name or ID, if the token can read schemas. */
	#findTable(table: string): AirtableTable | undefined {
		return this.#tables.find((t) => t.name === table || t.id === table)
	}

	/** Records of a watched table, given by the name or ID as configured, or the other of the two. */
	#watchedRecordsFor(table: string): AirtableRecord[] | undefined {
		const direct = this.#watchedRecords.get(table)
		if (direct) return direct.records
		const schema = this.#findTable(table)
		if (!schema) return undefined
		return (this.#watchedRecords.get(schema.name) ?? this.#watchedRecords.get(schema.id))?.records
	}

	async #start(client: AirtableClient): Promise<void> {
		try {
			await client.whoami()
		} catch (e) {
			if (client !== this.#client) return
			this.#handleError(e, null)
			// A bad token or base needs the user to fix the config; anything else may be temporary
			if (!(e instanceof AirtableError && e.isAuth)) {
				this.#pollTimer = setTimeout(() => void this.#start(client), START_RETRY_MS)
			}
			return
		}

		await this.#refreshSchema(client)
		if (client !== this.#client) return

		if (this.#watched.length > 0) {
			await this.#poll(client)
		} else if (this.#schemaReadable) {
			this.#setStatus(InstanceStatus.Ok)
		} else {
			// Without the schema scope nothing confirms the token can reach this base until an action runs
			this.#setStatus(InstanceStatus.Ok, 'Access to the base not checked')
		}
	}

	/** Load the base's tables, and again every minute so table lists and field names stay current. */
	async #refreshSchema(client: AirtableClient): Promise<void> {
		try {
			const tables = await client.listTables()
			if (client !== this.#client) return
			this.#schemaReadable = true
			const json = JSON.stringify(tables)
			if (json !== this.#tablesJson) {
				this.#tables = tables
				this.#tablesJson = json
				this.updateDefinitions()
				// Field names and primary fields feed the record variables
				if (this.#watchedRecords.size > 0) this.#applyRecords()
			}
		} catch (e) {
			if (client !== this.#client) return
			// Table lists are a convenience: without the schema scope, names can still be typed in
			if (this.#schemaReadable !== false) {
				this.log(
					'info',
					`Could not list tables (${errorMessage(e)}). Check the token has the schema.bases:read scope and access to this base`,
				)
			}
			this.#schemaReadable = false
		}
		this.#schemaTimer = setTimeout(() => void this.#refreshSchema(client), SCHEMA_REFRESH_MS)
	}

	async #poll(client: AirtableClient): Promise<void> {
		this.#pollRunning = true
		let failure: { table: string; error: unknown } | undefined
		let changed = false
		try {
			// One request per table (per 100 records); the client spaces them to respect the rate limit
			const maxRecords = this.config.maxRecords || 100
			const full: string[] = []
			for (const watched of this.#watched) {
				try {
					const records = await client.listRecords(watched.table, {
						view: watched.view,
						filterByFormula: watched.filter,
						fields: this.#requestedFields(watched),
						maxRecords,
					})
					if (client !== this.#client) return
					if (records.length >= maxRecords) full.push(watched.table)
					const json = JSON.stringify(records)
					if (this.#watchedRecords.get(watched.table)?.json !== json) {
						this.#watchedRecords.set(watched.table, { records, json })
						changed = true
					}
				} catch (e) {
					if (client !== this.#client) return
					failure ??= { table: watched.table, error: e }
				}
			}

			if (changed) this.#applyRecords()
			this.#reportFullTables(full, maxRecords)
			if (failure) this.#handleError(failure.error, failure.table)
			else if (full.length > 0) this.#setStatus(InstanceStatus.Ok, `Record limit reached: ${full.join(', ')}`)
			else this.#setStatus(InstanceStatus.Ok)
		} finally {
			if (client === this.#client) this.#pollRunning = false
		}

		if (client !== this.#client) return
		const delay = this.#pollAgain ? 0 : Math.max(1, this.config.pollInterval || 5) * 1000
		this.#pollAgain = false
		this.#pollTimer = setTimeout(() => void this.#poll(client), delay)
	}

	/** The fields to read for a table: its field list, plus the key field so variables can be named by it. */
	#requestedFields(watched: WatchedTable): string[] {
		if (watched.fields.length === 0) return []
		const key = this.#keyField(watched)
		return key && !watched.fields.includes(key) ? [...watched.fields, key] : watched.fields
	}

	#keyField(watched: WatchedTable): string {
		if (this.config.variableNaming !== 'key') return ''
		const schema = this.#findTable(watched.table)
		return this.config.keyField?.trim() || (schema?.fields.find((f) => f.id === schema.primaryFieldId)?.name ?? '')
	}

	/** Log once when a table starts or stops filling the record limit, as further records are silently left out. */
	#reportFullTables(full: string[], maxRecords: number): void {
		for (const table of full) {
			if (!this.#fullTables.has(table)) {
				this.log(
					'warn',
					`"${table}" has at least ${maxRecords} records, the maximum; any more are not watched. Use a view or filter, or raise the maximum`,
				)
			}
		}
		this.#fullTables = new Set(full)
	}

	#applyRecords(): void {
		const definitions: Record<string, string> = {}
		const values: Record<string, string | number | boolean> = {}

		for (const watched of this.#watched) {
			const records = this.#watchedRecords.get(watched.table)?.records ?? []
			const schema = this.#findTable(watched.table)
			const fieldNames =
				watched.fields.length > 0 ? watched.fields : collectFieldNames(records, schema?.fields.map((f) => f.name) ?? [])
			const result = buildRecordVariables(
				{ name: schema?.name ?? watched.table, prefix: watched.prefix },
				records,
				fieldNames,
				this.config.variableNaming,
				this.#keyField(watched),
				Object.fromEntries(schema?.fields.map((f) => [f.name, f.type]) ?? []),
			)
			Object.assign(definitions, result.definitions)
			Object.assign(values, result.values)
		}

		if (!sameKeys(definitions, this.#recordVariables)) {
			this.#recordVariables = definitions
			UpdateVariableDefinitions(this, definitions)
		}

		const changedValues = diffVariableValues(this.#variableValues, values)
		this.#variableValues = values
		this.setVariableValues({ ...changedValues, last_updated: new Date().toISOString() })
		this.checkFeedbacks('field_matches', 'field_value')
	}

	/** @param table the table being read when the error happened, if any */
	#handleError(e: unknown, table: string | null): void {
		const where = table ? `"${table}": ` : ''
		if (e instanceof AirtableError) {
			if (e.isAuth) {
				this.#setStatus(InstanceStatus.AuthenticationFailure, 'Token rejected')
			} else if (e.isRateLimit) {
				this.log('warn', 'Airtable rate limit hit, pausing requests for 30 seconds')
			} else if (e.isNotFound) {
				this.#setStatus(InstanceStatus.BadConfig, `${where}not found, or the token has no access to it`)
			} else if (e.status === 403 || e.status === 422) {
				this.#setStatus(InstanceStatus.BadConfig, `${where}${e.message}`)
			} else {
				this.#setStatus(InstanceStatus.UnknownError, `${where}${e.message}`)
			}
		} else {
			this.#setStatus(InstanceStatus.ConnectionFailure, errorMessage(e))
		}
	}

	#setStatus(status: InstanceStatus, message: string | null = null): void {
		if (this.#status?.status === status && this.#status.message === message) return
		this.#status = { status, message }
		this.updateStatus(status, message)
	}

	#teardown(): void {
		clearTimeout(this.#pollTimer)
		this.#pollTimer = undefined
		clearTimeout(this.#schemaTimer)
		this.#schemaTimer = undefined
		this.#pollAgain = false
		this.#pollRunning = false
		this.#client?.destroy()
		this.#client = undefined
	}
}

function sameKeys(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
	const ak = Object.keys(a)
	return ak.length === Object.keys(b).length && ak.every((k) => k in b)
}

function errorMessage(e: unknown): string {
	if (e instanceof Error && e.name === 'TimeoutError') return 'Request timed out'
	return e instanceof Error ? e.message : String(e)
}
