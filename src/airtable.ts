const API_ROOT = 'https://api.airtable.com/v0'
const REQUEST_TIMEOUT_MS = 10_000
// Airtable allows 5 requests per second per base
const MIN_REQUEST_SPACING_MS = 210
// After a 429 Airtable rejects every request for 30 seconds
const RATE_LIMIT_PENALTY_MS = 30_000
const MAX_PAGE_SIZE = 100

export type AirtableFieldValue =
	string | number | boolean | null | AirtableFieldValue[] | { [key: string]: AirtableFieldValue }

export type AirtableFields = Record<string, AirtableFieldValue>

export interface AirtableRecord {
	id: string
	createdTime: string
	fields: AirtableFields
}

export interface AirtableTable {
	id: string
	name: string
	primaryFieldId: string
	fields: { id: string; name: string; type: string }[]
	views: { id: string; name: string; type: string }[]
}

export interface ListRecordsQuery {
	view?: string
	filterByFormula?: string
	fields?: string[]
	maxRecords?: number
}

export class AirtableError extends Error {
	constructor(
		message: string,
		readonly status: number,
		readonly type: string,
	) {
		super(message)
		this.name = 'AirtableError'
	}

	/** The token itself was rejected */
	get isAuth(): boolean {
		return this.status === 401
	}

	/** Airtable answers 403 rather than 404 for a base, table or record that is missing or out of the token's reach */
	get isNotFound(): boolean {
		return this.status === 404 || this.type === 'INVALID_PERMISSIONS_OR_MODEL_NOT_FOUND'
	}

	get isRateLimit(): boolean {
		return this.status === 429
	}
}

/** Extract a base id from either a bare id or a pasted Airtable URL. */
export function parseBaseId(input: string): string | null {
	const match = /app[A-Za-z0-9]{14}/.exec(input ?? '')
	return match ? match[0] : null
}

export class AirtableClient {
	readonly #token: string
	readonly #baseId: string
	#queue: Promise<unknown> = Promise.resolve()
	#nextSlot = 0
	#destroyed = false
	readonly #abort = new AbortController()

	constructor(token: string, baseId: string) {
		this.#token = token
		this.#baseId = baseId
	}

	destroy(): void {
		this.#destroyed = true
		this.#abort.abort()
	}

	async whoami(signal?: AbortSignal): Promise<{ id: string; scopes?: string[] }> {
		return this.#request('GET', '/meta/whoami', undefined, signal)
	}

	async listTables(signal?: AbortSignal): Promise<AirtableTable[]> {
		const res = await this.#request<{ tables: AirtableTable[] }>(
			'GET',
			`/meta/bases/${this.#baseId}/tables`,
			undefined,
			signal,
		)
		return res.tables
	}

	async listRecords(table: string, query: ListRecordsQuery, signal?: AbortSignal): Promise<AirtableRecord[]> {
		const records: AirtableRecord[] = []
		const maxRecords = query.maxRecords ?? MAX_PAGE_SIZE
		let offset: string | undefined

		do {
			const params = new URLSearchParams()
			params.set('pageSize', String(Math.min(MAX_PAGE_SIZE, maxRecords)))
			params.set('maxRecords', String(maxRecords))
			if (query.view) params.set('view', query.view)
			if (query.filterByFormula) params.set('filterByFormula', query.filterByFormula)
			for (const field of query.fields ?? []) params.append('fields[]', field)
			if (offset) params.set('offset', offset)

			const page = await this.#request<{ records: AirtableRecord[]; offset?: string }>(
				'GET',
				`${this.#tablePath(table)}?${params.toString()}`,
				undefined,
				signal,
			)
			records.push(...page.records)
			offset = page.offset
		} while (offset && records.length < maxRecords)

		return records
	}

	async getRecord(table: string, recordId: string, signal?: AbortSignal): Promise<AirtableRecord> {
		return this.#request('GET', `${this.#tablePath(table)}/${encodeURIComponent(recordId)}`, undefined, signal)
	}

	async createRecord(
		table: string,
		fields: AirtableFields,
		typecast: boolean,
		signal?: AbortSignal,
	): Promise<AirtableRecord> {
		return this.#request('POST', this.#tablePath(table), { fields, typecast }, signal)
	}

	async updateRecord(
		table: string,
		recordId: string,
		fields: AirtableFields,
		typecast: boolean,
		signal?: AbortSignal,
	): Promise<AirtableRecord> {
		return this.#request(
			'PATCH',
			`${this.#tablePath(table)}/${encodeURIComponent(recordId)}`,
			{ fields, typecast },
			signal,
		)
	}

	async deleteRecord(table: string, recordId: string, signal?: AbortSignal): Promise<void> {
		await this.#request('DELETE', `${this.#tablePath(table)}/${encodeURIComponent(recordId)}`, undefined, signal)
	}

	/** The first record matching the formula, or null. */
	async findRecord(table: string, filterByFormula: string, signal?: AbortSignal): Promise<AirtableRecord | null> {
		const records = await this.listRecords(table, { filterByFormula, maxRecords: 1 }, signal)
		return records[0] ?? null
	}

	#tablePath(table: string): string {
		return `/${this.#baseId}/${encodeURIComponent(table)}`
	}

	/** Requests run one at a time, spaced to stay within the per-base rate limit. */
	async #request<T>(method: string, path: string, body: unknown, signal: AbortSignal | undefined): Promise<T> {
		const run = async (): Promise<T> => {
			const wait = this.#nextSlot - Date.now()
			if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait))
			this.#nextSlot = Date.now() + MIN_REQUEST_SPACING_MS
			if (this.#destroyed) throw new AirtableError('Connection closed', 0, 'DESTROYED')
			try {
				return await this.#send<T>(method, path, body, signal)
			} catch (e) {
				if (e instanceof AirtableError && e.isRateLimit) this.#nextSlot = Date.now() + RATE_LIMIT_PENALTY_MS
				throw e
			}
		}
		const result = this.#queue.then(run, run)
		this.#queue = result.catch(() => undefined)
		return result
	}

	async #send<T>(method: string, path: string, body: unknown, signal: AbortSignal | undefined): Promise<T> {
		const signals = [this.#abort.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]
		if (signal) signals.push(signal)

		const res = await fetch(`${API_ROOT}${path}`, {
			method,
			headers: {
				Authorization: `Bearer ${this.#token}`,
				...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
			},
			body: body === undefined ? undefined : JSON.stringify(body),
			signal: AbortSignal.any(signals),
		})

		const text = await res.text()
		const json: unknown = text ? safeJsonParse(text) : undefined
		if (!res.ok) throw errorFromResponse(res.status, json)
		return json as T
	}
}

function safeJsonParse(text: string): unknown {
	try {
		return JSON.parse(text)
	} catch {
		return undefined
	}
}

export function errorFromResponse(status: number, json: unknown): AirtableError {
	// Airtable returns either { error: "TYPE" } or { error: { type, message } }
	const err = (json as { error?: unknown } | undefined)?.error
	if (typeof err === 'string') return new AirtableError(`${err} (HTTP ${status})`, status, err)
	if (err && typeof err === 'object') {
		const { type, message } = err as { type?: string; message?: string }
		return new AirtableError(message ? `${message} (${type ?? status})` : `HTTP ${status}`, status, type ?? '')
	}
	return new AirtableError(`HTTP ${status}`, status, '')
}
