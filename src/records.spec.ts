import { describe, expect, it } from 'vitest'
import type { AirtableRecord } from './airtable.js'
import {
	buildRecordVariables,
	collectFieldNames,
	compareField,
	diffVariableValues,
	fieldEqualsFormula,
	fieldResultValue,
	formatFieldValue,
	incrementValue,
	parseFieldAssignments,
	toCellValue,
} from './records.js'

const record = (id: string, fields: AirtableRecord['fields']): AirtableRecord => ({
	id,
	createdTime: '2026-01-01T00:00:00.000Z',
	fields,
})

describe('fieldEqualsFormula', () => {
	it('compares the field as text', () => {
		expect(fieldEqualsFormula('Name', 'Cam 1', null)).toBe('{Name}&""="Cam 1"')
	})
	it('escapes quotes, backslashes and braces', () => {
		expect(fieldEqualsFormula('A}b', 'say "hi" \\ bye', 'singleLineText')).toBe('{A\\}b}&""="say \\"hi\\" \\\\ bye"')
	})
	it('formats date fields as YYYY-MM-DD', () => {
		expect(fieldEqualsFormula('Start date', '2026-12-14', 'date')).toBe(
			'DATETIME_FORMAT({Start date}, "YYYY-MM-DD")="2026-12-14"',
		)
	})
})

describe('formatFieldValue', () => {
	it.each([
		[undefined, ''],
		[null, ''],
		[true, 'true'],
		[3.5, '3.5'],
		[['Red', 'Blue'], 'Red, Blue'],
		[{ id: 'usr1', email: 'a@b.c', name: 'Ann' }, 'Ann'],
		[[{ id: 'att1', url: 'https://x', filename: 'logo.png' }], 'logo.png'],
		[{ state: 'generated', value: 'AI text', isStale: false }, 'AI text'],
	])('%j -> %j', (value, expected) => {
		expect(formatFieldValue(value)).toBe(expected)
	})
})

describe('fieldResultValue', () => {
	it('keeps scalars and reports missing checkboxes as false', () => {
		expect(fieldResultValue(3, 'number')).toBe(3)
		expect(fieldResultValue(undefined, 'number')).toBe('')
		expect(fieldResultValue(undefined, 'checkbox')).toBe(false)
		expect(fieldResultValue(true, 'checkbox')).toBe(true)
		expect(fieldResultValue(undefined, null)).toBe('')
	})
})

describe('compareField', () => {
	it('compares text case-insensitively', () => {
		expect(compareField('Live', 'equals', 'live')).toBe(true)
		expect(compareField('Live', 'not_equals', 'live')).toBe(false)
		expect(compareField(['Cam 1', 'Cam 2'], 'contains', 'cam 2')).toBe(true)
	})
	it('compares numbers', () => {
		expect(compareField(10, 'greater', '9')).toBe(true)
		expect(compareField(10, 'less', '9')).toBe(false)
		expect(compareField(undefined, 'less', '9')).toBe(false)
		expect(compareField('abc', 'greater', '1')).toBe(false)
	})
	it('treats a missing checkbox as unchecked', () => {
		expect(compareField(undefined, 'checked', '')).toBe(false)
		expect(compareField(undefined, 'unchecked', '')).toBe(true)
		expect(compareField(true, 'checked', '')).toBe(true)
	})
	it('checks emptiness', () => {
		expect(compareField(undefined, 'empty', '')).toBe(true)
		expect(compareField([], 'empty', '')).toBe(true)
		expect(compareField('x', 'not_empty', '')).toBe(true)
	})
})

describe('parseFieldAssignments', () => {
	it('parses one assignment per line', () => {
		expect(parseFieldAssignments('Name = Cam 1\n\nNotes = a = b\nOld =')).toEqual({
			Name: 'Cam 1',
			Notes: 'a = b',
			Old: null,
		})
	})
	it('parses a JSON object', () => {
		expect(parseFieldAssignments(' {"Count": 3, "Live": true} ')).toEqual({ Count: 3, Live: true })
	})
	it('rejects invalid input', () => {
		expect(() => parseFieldAssignments('{"a":')).toThrow(/not valid JSON/)
		expect(() => parseFieldAssignments('[1]')).toThrow(/Field name = value/)
		expect(() => parseFieldAssignments('no equals sign')).toThrow(/Field name = value/)
	})
	it('returns nothing for empty input', () => {
		expect(parseFieldAssignments('  ')).toEqual({})
	})
})

describe('incrementValue', () => {
	it('adds to numbers, treating empty as 0', () => {
		expect(incrementValue(4, 1)).toBe(5)
		expect(incrementValue(undefined, 2)).toBe(2)
		expect(incrementValue(null, -1)).toBe(-1)
		expect(incrementValue('7', -2)).toBe(5)
		expect(incrementValue(0.1, 0.2)).toBe(0.3)
	})
	it('rejects values that are not numbers', () => {
		expect(() => incrementValue('abc', 1)).toThrow(/not a number/)
		expect(() => incrementValue(true, 1)).toThrow(/not a number/)
		expect(() => incrementValue(['1'], 1)).toThrow(/not a number/)
	})
})

describe('diffVariableValues', () => {
	it('sends changed values and clears removed ones', () => {
		expect(diffVariableValues({ a: 1, b: 'x', c: true }, { a: 1, b: 'y', d: 0 })).toEqual({
			b: 'y',
			c: undefined,
			d: 0,
		})
	})
	it('is empty when nothing changed', () => {
		expect(diffVariableValues({ a: 1 }, { a: 1 })).toEqual({})
	})
})

describe('toCellValue', () => {
	it('converts by type', () => {
		expect(toCellValue('12.5', 'number')).toBe(12.5)
		expect(toCellValue('Yes', 'boolean')).toBe(true)
		expect(toCellValue('0', 'boolean')).toBe(false)
		expect(toCellValue('anything', 'clear')).toBe(null)
		expect(toCellValue(' x ', 'text')).toBe(' x ')
	})
	it('rejects non-numbers', () => {
		expect(() => toCellValue('', 'number')).toThrow()
		expect(() => toCellValue('ten', 'number')).toThrow()
	})
})

describe('buildRecordVariables', () => {
	const records = [
		record('rec1', { Name: 'Camera 1', 'On Air': true, Count: 2 }),
		record('rec2', { Name: 'Camera 1' }),
		record('rec3', { Count: 5 }),
	]
	const table = { name: 'Cameras', prefix: 'cameras' }
	const CREATED = '2026-01-01T00:00:00.000Z'

	it('names variables by table and row', () => {
		const { definitions, values } = buildRecordVariables(table, records, ['Name', 'On Air'], 'row', '', {
			'On Air': 'checkbox',
		})
		expect(values).toEqual({
			cameras_record_count: 3,
			cameras_r1_id: 'rec1',
			cameras_r1_created: CREATED,
			cameras_r1_name: 'Camera 1',
			cameras_r1_on_air: true,
			cameras_r2_id: 'rec2',
			cameras_r2_created: CREATED,
			cameras_r2_name: 'Camera 1',
			cameras_r2_on_air: false,
			cameras_r3_id: 'rec3',
			cameras_r3_created: CREATED,
			cameras_r3_name: '',
			cameras_r3_on_air: false,
		})
		expect(definitions.cameras_r1_on_air).toBe('Cameras row 1: On Air')
		expect(definitions.cameras_r1_created).toBe('Cameras row 1: created time')
	})

	it('names variables by key, falling back to the row for duplicate or blank keys', () => {
		const { values } = buildRecordVariables(table, records, ['Count'], 'key', 'Name', {})
		expect(values).toEqual({
			cameras_record_count: 3,
			cameras_camera_1_id: 'rec1',
			cameras_camera_1_created: CREATED,
			cameras_camera_1_count: 2,
			cameras_r2_id: 'rec2',
			cameras_r2_created: CREATED,
			cameras_r2_count: '',
			cameras_r3_id: 'rec3',
			cameras_r3_created: CREATED,
			cameras_r3_count: 5,
		})
	})

	it('uses rows when no key field is known', () => {
		const { values } = buildRecordVariables(table, records.slice(0, 1), [], 'key', '', {})
		expect(values).toEqual({ cameras_record_count: 1, cameras_r1_id: 'rec1', cameras_r1_created: CREATED })
	})
})

describe('collectFieldNames', () => {
	it('keeps preferred fields first and adds the rest in order', () => {
		const records = [record('a', { B: 1, C: 2 }), record('b', { D: 3, B: 4 })]
		expect(collectFieldNames(records, ['A'])).toEqual(['A', 'B', 'C', 'D'])
	})
})
