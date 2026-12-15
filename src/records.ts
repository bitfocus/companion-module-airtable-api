import { sanitizeVariable } from '@companion-module/base'
import type { AirtableFields, AirtableFieldValue, AirtableRecord } from './airtable.js'

/**
 * A formula matching records whose field, converted to text, equals the value.
 * Concatenating with "" makes number, checkbox and select fields comparable to typed text;
 * date fields need formatting, as their text form is not the YYYY-MM-DD the API returns.
 *
 * @param fieldType the Airtable field type, when the schema is known
 */
export function fieldEqualsFormula(field: string, value: string, fieldType: string | null): string {
	const escapedField = `{${field.replace(/\\/g, '\\\\').replace(/}/g, '\\}')}}`
	const escapedValue = `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
	if (fieldType === 'date') return `DATETIME_FORMAT(${escapedField}, "YYYY-MM-DD")=${escapedValue}`
	return `${escapedField}&""=${escapedValue}`
}

/** Render any Airtable cell value as display text. */
export function formatFieldValue(value: AirtableFieldValue | undefined): string {
	if (value === undefined || value === null) return ''
	if (typeof value === 'boolean') return value ? 'true' : 'false'
	if (typeof value === 'string' || typeof value === 'number') return String(value)
	if (Array.isArray(value)) return value.map(formatFieldValue).join(', ')
	// Collaborators have a name, attachments a filename, AI text a value, buttons a label
	for (const key of ['name', 'filename', 'value', 'label', 'email', 'url', 'id']) {
		const v = value[key]
		if (typeof v === 'string' || typeof v === 'number') return String(v)
	}
	return JSON.stringify(value)
}

/**
 * A cell value as a variable/feedback value: scalars as-is, everything else as text.
 * @param fieldType the Airtable field type, when the schema is known
 */
export function fieldResultValue(
	value: AirtableFieldValue | undefined,
	fieldType: string | null,
): string | number | boolean {
	// Airtable leaves unchecked checkboxes out of the record
	if (fieldType === 'checkbox') return value === true
	if (typeof value === 'number' || typeof value === 'boolean') return value
	return formatFieldValue(value)
}

export type Comparison =
	'equals' | 'not_equals' | 'contains' | 'greater' | 'less' | 'empty' | 'not_empty' | 'checked' | 'unchecked'

export function compareField(value: AirtableFieldValue | undefined, comparison: Comparison, target: string): boolean {
	const text = formatFieldValue(value)
	switch (comparison) {
		case 'equals':
			return text.toLowerCase() === target.toLowerCase()
		case 'not_equals':
			return text.toLowerCase() !== target.toLowerCase()
		case 'contains':
			return text.toLowerCase().includes(target.toLowerCase())
		case 'greater':
		case 'less': {
			const a = Number(text)
			const b = Number(target)
			if (text === '' || Number.isNaN(a) || Number.isNaN(b)) return false
			return comparison === 'greater' ? a > b : a < b
		}
		case 'empty':
			return text === ''
		case 'not_empty':
			return text !== ''
		case 'checked':
			// Airtable omits unchecked checkboxes from the record entirely
			return value === true
		case 'unchecked':
			return value !== true
	}
}

/**
 * Parse field assignments: either a JSON object, or one `Field name = value` per line.
 * Line values are sent as text; use JSON (or typecast) for numbers, checkboxes and lists.
 */
export function parseFieldAssignments(input: string): AirtableFields {
	const trimmed = input.trim()
	if (trimmed === '') return {}

	if (trimmed.startsWith('{')) {
		let parsed: unknown
		try {
			parsed = JSON.parse(trimmed)
		} catch (e) {
			throw new Error(`Fields are not valid JSON: ${e instanceof Error ? e.message : String(e)}`, { cause: e })
		}
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
			throw new Error('Fields JSON must be an object of field name to value')
		}
		return parsed as AirtableFields
	}

	const fields: AirtableFields = {}
	for (const rawLine of trimmed.split(/\r?\n/)) {
		const line = rawLine.trim()
		if (line === '') continue
		const eq = line.indexOf('=')
		if (eq <= 0) throw new Error(`Expected "Field name = value", got "${line}"`)
		const value = line.slice(eq + 1).trim()
		fields[line.slice(0, eq).trim()] = value === '' ? null : value
	}
	return fields
}

/** Add to a number cell; an empty cell counts as 0. */
export function incrementValue(current: AirtableFieldValue | undefined, amount: number): number {
	if (current === undefined || current === null || current === '') return amount
	const n = typeof current === 'number' ? current : Number(current)
	if (typeof current === 'boolean' || typeof current === 'object' || Number.isNaN(n)) {
		throw new Error(`Current value "${formatFieldValue(current)}" is not a number`)
	}
	// Round away floating point noise, e.g. 0.1 + 0.2
	return Math.round((n + amount) * 1e9) / 1e9
}

export type CellInputType = 'text' | 'number' | 'boolean' | 'clear'

/** Convert a typed-in value into the JSON shape Airtable expects for that kind of field. */
export function toCellValue(raw: string, type: CellInputType): AirtableFieldValue {
	switch (type) {
		case 'clear':
			return null
		case 'number': {
			const n = Number(raw.trim())
			if (raw.trim() === '' || Number.isNaN(n)) throw new Error(`"${raw}" is not a number`)
			return n
		}
		case 'boolean':
			return ['true', '1', 'yes', 'on', 'checked'].includes(raw.trim().toLowerCase())
		case 'text':
			return raw
	}
}

export function variableSegment(text: string): string {
	return sanitizeVariable(text.trim().toLowerCase(), { ' ': '_' })
}

export type VariableNaming = 'row' | 'key'

export interface RecordVariables {
	/** variable id -> display name */
	definitions: Record<string, string>
	values: Record<string, string | number | boolean>
}

/**
 * Variables for one watched table: `<table>_record_count`, and `<table>_<record>_id` and
 * `<table>_<record>_<field>` per record, where `<record>` is `r<row>` or the sanitized key field value.
 */
export function buildRecordVariables(
	table: { name: string; prefix: string },
	records: AirtableRecord[],
	fieldNames: string[],
	naming: VariableNaming,
	keyField: string,
	fieldTypes: Record<string, string>,
): RecordVariables {
	const definitions: Record<string, string> = {
		[`${table.prefix}_record_count`]: `${table.name}: number of records`,
	}
	const values: Record<string, string | number | boolean> = {
		[`${table.prefix}_record_count`]: records.length,
	}
	const usedPrefixes = new Set<string>()

	records.forEach((record, index) => {
		const row = index + 1
		let recordPrefix = `r${row}`
		let label = `row ${row}`
		if (naming === 'key' && keyField) {
			const key = variableSegment(formatFieldValue(record.fields[keyField]))
			// Fall back to the row so duplicate or blank keys don't collide
			if (key && !usedPrefixes.has(key)) {
				recordPrefix = key
				label = formatFieldValue(record.fields[keyField])
			}
		}
		usedPrefixes.add(recordPrefix)

		const prefix = `${table.prefix}_${recordPrefix}`
		definitions[`${prefix}_id`] = `${table.name} ${label}: record ID`
		values[`${prefix}_id`] = record.id
		definitions[`${prefix}_created`] = `${table.name} ${label}: created time`
		values[`${prefix}_created`] = record.createdTime
		for (const field of fieldNames) {
			const segment = variableSegment(field)
			if (!segment) continue
			definitions[`${prefix}_${segment}`] = `${table.name} ${label}: ${field}`
			values[`${prefix}_${segment}`] = fieldResultValue(record.fields[field], fieldTypes[field] ?? null)
		}
	})

	return { definitions, values }
}

/** The values that changed, with `undefined` for variables that no longer exist so they are cleared. */
export function diffVariableValues(
	previous: Record<string, string | number | boolean>,
	next: Record<string, string | number | boolean>,
): Record<string, string | number | boolean | undefined> {
	const changed: Record<string, string | number | boolean | undefined> = {}
	for (const [id, value] of Object.entries(next)) {
		if (previous[id] !== value) changed[id] = value
	}
	for (const id of Object.keys(previous)) {
		if (!(id in next)) changed[id] = undefined
	}
	return changed
}

/** Field names present in any record, in first-seen order (Airtable omits empty fields). */
export function collectFieldNames(records: AirtableRecord[], preferred: string[]): string[] {
	const names = new Set(preferred)
	for (const record of records) for (const name of Object.keys(record.fields)) names.add(name)
	return [...names]
}
