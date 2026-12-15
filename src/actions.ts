import type { CompanionActionDefinitions } from '@companion-module/base'
import type ModuleInstance from './main.js'
import { fieldOption, recordOptions, tableOption, type RecordSelectorOptions } from './options.js'
import { fieldResultValue, incrementValue, parseFieldAssignments, toCellValue, type CellInputType } from './records.js'

type TableOptions = { table: string }
type RecordOptions = TableOptions & RecordSelectorOptions

export type ActionsSchema = {
	create_record: { options: TableOptions & { fields: string; typecast: boolean }; result: string }
	update_record: { options: RecordOptions & { fields: string; typecast: boolean } }
	set_field: {
		options: RecordOptions & { field: string; valueType: CellInputType; value: string; typecast: boolean }
	}
	set_checkbox: { options: RecordOptions & { field: string; mode: 'on' | 'off' | 'toggle' } }
	increment_field: { options: RecordOptions & { field: string; amount: number }; result: number }
	delete_record: { options: RecordOptions }
	get_field: { options: RecordOptions & { field: string }; result: string | number | boolean }
	refresh: { options: Record<string, never> }
}

const FIELDS_DESCRIPTION =
	'One "Field name = value" per line, or a JSON object such as {"Status": "Live", "Count": 3}. With "Convert values" on, numbers and checkboxes (true/false) work in either form.'

export function UpdateActions(self: ModuleInstance): void {
	const table = tableOption(self.tableChoices(), self.defaultTable())
	const record = recordOptions()
	const typecast = {
		type: 'checkbox',
		id: 'typecast',
		label: 'Convert values to match field types',
		default: true,
		tooltip: 'Lets Airtable turn text into numbers, dates and new select options',
	} as const

	const actions: CompanionActionDefinitions<ActionsSchema> = {
		create_record: {
			name: 'Create record',
			description: 'Returns the new record ID',
			options: [
				table,
				{
					type: 'textinput',
					id: 'fields',
					label: 'Fields',
					default: 'Name = ',
					multiline: true,
					useVariables: true,
					description: FIELDS_DESCRIPTION,
				},
				typecast,
			],
			hasResult: true,
			callback: async ({ options }, { signal }) =>
				self.runAction('Create record', options.table, async () => {
					const created = await self.client.createRecord(
						options.table,
						parseFieldAssignments(options.fields),
						options.typecast,
						signal,
					)
					return created.id
				}),
		},
		update_record: {
			name: 'Update record',
			options: [
				table,
				...record,
				{
					type: 'textinput',
					id: 'fields',
					label: 'Fields',
					default: '',
					multiline: true,
					useVariables: true,
					description: FIELDS_DESCRIPTION,
				},
				typecast,
			],
			callback: async ({ options }, { signal }) =>
				self.runAction('Update record', options.table, async () => {
					const fields = parseFieldAssignments(options.fields)
					const id = await self.resolveRecordId(options.table, options, signal)
					await self.client.updateRecord(options.table, id, fields, options.typecast, signal)
				}),
		},
		set_field: {
			name: 'Set field value',
			options: [
				table,
				...record,
				fieldOption(),
				{
					type: 'dropdown',
					id: 'valueType',
					label: 'Value type',
					choices: [
						{ id: 'text', label: 'Text' },
						{ id: 'number', label: 'Number' },
						{ id: 'boolean', label: 'Checkbox (true/false)' },
						{ id: 'clear', label: 'Clear the field' },
					],
					default: 'text',
					disableAutoExpression: true,
				},
				{
					type: 'textinput',
					id: 'value',
					label: 'Value',
					default: '',
					useVariables: true,
					isVisibleExpression: `$(options:valueType) != 'clear'`,
				},
				typecast,
			],
			callback: async ({ options }, { signal }) =>
				self.runAction('Set field', options.table, async () => {
					const value = toCellValue(options.value, options.valueType)
					const id = await self.resolveRecordId(options.table, options, signal)
					await self.client.updateRecord(options.table, id, { [options.field]: value }, options.typecast, signal)
				}),
		},
		set_checkbox: {
			name: 'Set checkbox',
			options: [
				table,
				...record,
				fieldOption('Checkbox field'),
				{
					type: 'dropdown',
					id: 'mode',
					label: 'Set to',
					choices: [
						{ id: 'toggle', label: 'Toggle' },
						{ id: 'on', label: 'Checked' },
						{ id: 'off', label: 'Unchecked' },
					],
					default: 'toggle',
					disableAutoExpression: true,
				},
			],
			callback: async ({ options }, { signal }) =>
				self.runAction('Set checkbox', options.table, async () => {
					const id = await self.resolveRecordId(options.table, options, signal)
					await self.withFieldLock(options.table, id, options.field, async () => {
						let checked = options.mode === 'on'
						if (options.mode === 'toggle') {
							// Read the live value rather than the polled one, which may be stale or not watched
							const current = await self.client.getRecord(options.table, id, signal)
							checked = current.fields[options.field] !== true
						}
						await self.client.updateRecord(options.table, id, { [options.field]: checked }, false, signal)
					})
				}),
		},
		increment_field: {
			name: 'Increment number field',
			description: 'Adds to a number field (use a negative amount to subtract) and returns the new value',
			options: [
				table,
				...record,
				fieldOption('Number field'),
				{
					type: 'number',
					id: 'amount',
					label: 'Amount',
					default: 1,
					min: -1_000_000_000,
					max: 1_000_000_000,
				},
			],
			hasResult: true,
			callback: async ({ options }, { signal }) =>
				self.runAction('Increment field', options.table, async () => {
					const id = await self.resolveRecordId(options.table, options, signal)
					return self.withFieldLock(options.table, id, options.field, async () => {
						// Read the live value: the polled one may be stale, and the table may not be watched
						const current = await self.client.getRecord(options.table, id, signal)
						const value = incrementValue(current.fields[options.field], options.amount)
						await self.client.updateRecord(options.table, id, { [options.field]: value }, false, signal)
						return value
					})
				}),
		},
		delete_record: {
			name: 'Delete record',
			options: [table, ...record],
			callback: async ({ options }, { signal }) =>
				self.runAction('Delete record', options.table, async () => {
					const id = await self.resolveRecordId(options.table, options, signal)
					await self.client.deleteRecord(options.table, id, signal)
				}),
		},
		get_field: {
			name: 'Get field value',
			description: 'Reads one field of a record, from any table, and returns its value',
			options: [table, ...record, fieldOption()],
			hasResult: true,
			callback: async ({ options }, { signal }) => {
				try {
					const id = await self.resolveRecordId(options.table, options, signal)
					const found = await self.client.getRecord(options.table, id, signal)
					return fieldResultValue(found.fields[options.field], self.fieldType(options.table, options.field))
				} catch (e) {
					self.log('error', `Get field failed: ${e instanceof Error ? e.message : String(e)}`)
					throw e
				}
			},
		},
		refresh: {
			name: 'Refresh watched records',
			options: [],
			callback: () => self.refresh(),
		},
	}

	self.setActionDefinitions(actions)
}
