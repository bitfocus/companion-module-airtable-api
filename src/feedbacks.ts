import type { CompanionFeedbackDefinitions } from '@companion-module/base'
import type ModuleInstance from './main.js'
import {
	COMPARISON_CHOICES,
	fieldOption,
	tableOption,
	watchedRecordOptions,
	type WatchedRecordSelectorOptions,
} from './options.js'
import { compareField, fieldResultValue, type Comparison } from './records.js'

export type FeedbacksSchema = {
	field_matches: {
		type: 'boolean'
		options: { table: string } & WatchedRecordSelectorOptions & { field: string; comparison: Comparison; value: string }
	}
	field_value: {
		type: 'value'
		options: { table: string } & WatchedRecordSelectorOptions & { field: string }
		result: string | number | boolean
	}
}

export function UpdateFeedbacks(self: ModuleInstance): void {
	const table = tableOption(
		self.watchedTables.map((w) => ({ id: w.table, label: w.table })),
		self.watchedTables[0]?.table ?? '',
	)
	const record = [table, ...watchedRecordOptions()]

	const feedbacks: CompanionFeedbackDefinitions<FeedbacksSchema> = {
		field_matches: {
			type: 'boolean',
			name: 'Field value matches',
			description: 'Uses the records of a watched table',
			defaultStyle: {
				bgcolor: 0x00cc00,
				color: 0x000000,
			},
			options: [
				...record,
				fieldOption(),
				{
					type: 'dropdown',
					id: 'comparison',
					label: 'Comparison',
					choices: COMPARISON_CHOICES,
					default: 'equals',
					disableAutoExpression: true,
				},
				{
					type: 'textinput',
					id: 'value',
					label: 'Value',
					default: '',
					useVariables: true,
					isVisibleExpression: `!includes(['empty', 'not_empty', 'checked', 'unchecked'], $(options:comparison))`,
				},
			],
			callback: ({ options }) => {
				const found = self.findWatchedRecord(options.table, options)
				if (!found) return false
				return compareField(found.fields[options.field], options.comparison, options.value)
			},
		},
		field_value: {
			type: 'value',
			name: 'Field value',
			description: 'The value of a field in a watched table, for use in expressions',
			options: [...record, fieldOption()],
			callback: ({ options }) =>
				fieldResultValue(
					self.findWatchedRecord(options.table, options)?.fields[options.field],
					self.fieldType(options.table, options.field),
				),
		},
	}

	self.setFeedbackDefinitions(feedbacks)
}
