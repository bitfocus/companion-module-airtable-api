import { describe, expect, it } from 'vitest'
import { parseWatchList } from './config.js'

describe('parseWatchList', () => {
	it('reads tables with optional view and filter', () => {
		expect(parseWatchList('Cameras\n\n  Rundown | Show order | {Status} = "Live"  \nCrew | Today')).toEqual([
			{ table: 'Cameras', view: undefined, filter: undefined, prefix: 'cameras' },
			{ table: 'Rundown', view: 'Show order', filter: '{Status} = "Live"', prefix: 'rundown' },
			{ table: 'Crew', view: 'Today', filter: undefined, prefix: 'crew' },
		])
	})

	it('allows a filter without a view', () => {
		expect(parseWatchList('Crew | | {On site}')[0]).toMatchObject({ view: undefined, filter: '{On site}' })
	})

	it('skips duplicate tables and keeps prefixes unique', () => {
		expect(parseWatchList('Show Notes\nShow-Notes\nShow Notes | Grid\n!!!').map((w) => w.prefix)).toEqual([
			'show_notes',
			'show-notes',
			'!!!',
		])
		expect(parseWatchList('A b\nA_b').map((w) => w.prefix)).toEqual(['a_b', 'a_b_2'])
	})

	it('is empty for no input', () => {
		expect(parseWatchList('')).toEqual([])
	})
})
