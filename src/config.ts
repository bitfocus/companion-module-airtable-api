import type { SomeCompanionConfigField } from '@companion-module/base'
import { variableSegment, type VariableNaming } from './records.js'

export type ModuleConfig = {
	baseId: string
	watchTables: string
	maxRecords: number
	pollInterval: number
	variableNaming: VariableNaming
	keyField: string
}

export type ModuleSecrets = {
	token: string
}

export function GetConfigFields(): SomeCompanionConfigField[] {
	return [
		{
			type: 'static-text',
			id: 'info',
			label: 'Access',
			width: 12,
			value:
				'Create a personal access token at airtable.com/create/tokens with the scopes data.records:read, data.records:write and (for table lists) schema.bases:read, and give it access to your base.',
		},
		{
			type: 'secret-text',
			id: 'token',
			label: 'Personal access token',
			width: 8,
		},
		{
			type: 'textinput',
			id: 'baseId',
			label: 'Base ID',
			width: 4,
			description: 'Starts with "app". You can also paste the URL of the base.',
		},
		{
			type: 'textinput',
			id: 'watchTables',
			label: 'Watched tables',
			width: 12,
			multiline: true,
			description:
				'Records from these tables are polled into variables and feedbacks. One table per line: "Table | View | Filter formula | Field, Field", where everything after the table is optional (leave a part empty to skip it). Leave empty to only use actions.',
		},
		{
			type: 'number',
			id: 'maxRecords',
			label: 'Maximum records per table',
			width: 4,
			min: 1,
			max: 10_000,
			default: 100,
			asInteger: true,
			description: 'Every 100 records is one request to Airtable on each poll; use a view or filter for large tables',
		},
		{
			type: 'number',
			id: 'pollInterval',
			label: 'Poll interval (seconds)',
			width: 4,
			min: 1,
			max: 3600,
			default: 5,
		},
		{
			type: 'dropdown',
			id: 'variableNaming',
			label: 'Name record variables by',
			width: 4,
			choices: [
				{ id: 'row', label: 'Row number (r1_name)' },
				{ id: 'key', label: 'Key field value (camera_1_name)' },
			],
			default: 'row',
			disableAutoExpression: true,
		},
		{
			type: 'textinput',
			id: 'keyField',
			label: 'Key field',
			width: 6,
			description:
				"A field with a unique value per record. Leave empty to use each table's primary field (needs the schema.bases:read scope).",
			isVisibleExpression: `$(options:variableNaming) == 'key'`,
		},
	]
}

export interface WatchedTable {
	/** The table name or ID as written in the config */
	table: string
	view: string | undefined
	filter: string | undefined
	/** Only these fields are read, or every field when empty */
	fields: string[]
	/** Unique variable id prefix for this table */
	prefix: string
}

/** Parse the watched tables list: one `Table | View | Filter | Fields` entry per line, the last three optional. */
export function parseWatchList(input: string): WatchedTable[] {
	const watched: WatchedTable[] = []
	const prefixes = new Set<string>()

	for (const line of (input ?? '').split(/\r?\n/)) {
		const [table = '', view = '', filter = '', fields = ''] = line.split('|').map((part) => part.trim())
		if (!table || watched.some((w) => w.table === table)) continue

		const base = variableSegment(table) || `table${watched.length + 1}`
		let prefix = base
		for (let n = 2; prefixes.has(prefix); n++) prefix = `${base}_${n}`
		prefixes.add(prefix)

		watched.push({
			table,
			view: view || undefined,
			filter: filter || undefined,
			fields: [...new Set(fields.split(',').map((f) => f.trim()))].filter((f) => f !== ''),
			prefix,
		})
	}
	return watched
}
