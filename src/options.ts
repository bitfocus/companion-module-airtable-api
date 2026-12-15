import type {
	CompanionInputFieldDropdown,
	CompanionInputFieldNumber,
	CompanionInputFieldTextInput,
	DropdownChoice,
} from '@companion-module/base'
import type { Comparison } from './records.js'

export type RecordBy = 'id' | 'field' | 'row'

export type RecordSelectorOptions = {
	recordBy: RecordBy
	recordId: string
	matchField: string
	matchValue: string
}

export type WatchedRecordSelectorOptions = RecordSelectorOptions & {
	row: number
}

export function tableOption(
	choices: DropdownChoice<string>[],
	defaultTable: string,
): CompanionInputFieldDropdown<'table', string> {
	return {
		type: 'dropdown',
		id: 'table',
		label: 'Table',
		choices,
		default: defaultTable,
		allowCustom: true,
		tooltip: 'Pick a table, or type its name or ID',
	}
}

type RecordSelectorField =
	| CompanionInputFieldDropdown<'recordBy', string>
	| CompanionInputFieldTextInput<'recordId' | 'matchField' | 'matchValue'>

function recordSelectorFields(choices: DropdownChoice<string>[], defaultBy: RecordBy): RecordSelectorField[] {
	return [
		{
			type: 'dropdown',
			id: 'recordBy',
			label: 'Find record by',
			choices,
			default: defaultBy,
			disableAutoExpression: true,
		},
		{
			type: 'textinput',
			id: 'recordId',
			label: 'Record ID',
			default: '',
			useVariables: true,
			tooltip: 'Starts with "rec"',
			isVisibleExpression: `$(options:recordBy) == 'id'`,
		},
		{
			type: 'textinput',
			id: 'matchField',
			label: 'Match field',
			default: 'Name',
			isVisibleExpression: `$(options:recordBy) == 'field'`,
		},
		{
			type: 'textinput',
			id: 'matchValue',
			label: 'Match value',
			default: '',
			useVariables: true,
			description: 'The first record whose field equals this value is used',
			isVisibleExpression: `$(options:recordBy) == 'field'`,
		},
	]
}

/** Options picking any record of a table, for actions. */
export function recordOptions(): RecordSelectorField[] {
	return recordSelectorFields(
		[
			{ id: 'field', label: 'Field value' },
			{ id: 'id', label: 'Record ID' },
		],
		'field',
	)
}

/** Options picking a record of the watched table, for feedbacks. */
export function watchedRecordOptions(): (RecordSelectorField | CompanionInputFieldNumber<'row'>)[] {
	const [recordBy, ...rest] = recordSelectorFields(
		[
			{ id: 'row', label: 'Row' },
			{ id: 'field', label: 'Field value' },
			{ id: 'id', label: 'Record ID' },
		],
		'row',
	)
	return [
		recordBy,
		{
			type: 'number',
			id: 'row',
			label: 'Row',
			default: 1,
			min: 1,
			max: 1000,
			asInteger: true,
			isVisibleExpression: `$(options:recordBy) == 'row'`,
		},
		...rest,
	]
}

export function fieldOption(label = 'Field'): CompanionInputFieldTextInput<'field'> {
	return {
		type: 'textinput',
		id: 'field',
		label,
		default: '',
		useVariables: true,
	}
}

export const COMPARISON_CHOICES: DropdownChoice<Comparison>[] = [
	{ id: 'equals', label: 'Equals' },
	{ id: 'not_equals', label: 'Does not equal' },
	{ id: 'contains', label: 'Contains' },
	{ id: 'greater', label: 'Greater than' },
	{ id: 'less', label: 'Less than' },
	{ id: 'empty', label: 'Is empty' },
	{ id: 'not_empty', label: 'Is not empty' },
	{ id: 'checked', label: 'Is checked' },
	{ id: 'unchecked', label: 'Is not checked' },
]
