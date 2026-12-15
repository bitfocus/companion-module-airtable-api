import { afterEach, describe, expect, it, vi } from 'vitest'
import { AirtableClient, AirtableError, errorFromResponse, parseBaseId } from './airtable.js'

describe('parseBaseId', () => {
	it('accepts a bare id or a URL', () => {
		expect(parseBaseId('appAbCdEfGhIjKlMn')).toBe('appAbCdEfGhIjKlMn')
		expect(parseBaseId('https://airtable.com/appAbCdEfGhIjKlMn/tblX/viwY')).toBe('appAbCdEfGhIjKlMn')
		expect(parseBaseId('appShort')).toBe(null)
		expect(parseBaseId('')).toBe(null)
	})
})

describe('errorFromResponse', () => {
	it('reads both error shapes', () => {
		const a = errorFromResponse(404, { error: 'NOT_FOUND' })
		expect(a.type).toBe('NOT_FOUND')
		const b = errorFromResponse(422, { error: { type: 'INVALID_FILTER_BY_FORMULA', message: 'Bad formula' } })
		expect(b.message).toBe('Bad formula (INVALID_FILTER_BY_FORMULA)')
		expect(errorFromResponse(401, undefined).isAuth).toBe(true)
		// Airtable reports a missing table or record, or a base out of reach, as 403
		const missing = errorFromResponse(403, {
			error: { type: 'INVALID_PERMISSIONS_OR_MODEL_NOT_FOUND', message: 'Invalid permissions, or not found' },
		})
		expect(missing.isAuth).toBe(false)
		expect(missing.isNotFound).toBe(true)
		expect(errorFromResponse(404, { error: 'NOT_FOUND' }).isNotFound).toBe(true)
		expect(errorFromResponse(429, undefined).isRateLimit).toBe(true)
	})
})

describe('AirtableClient', () => {
	afterEach(() => {
		vi.unstubAllGlobals()
	})

	function stubFetch(responses: { status?: number; body: unknown }[]) {
		const fetchMock = vi.fn(async () => {
			const next = responses.shift()
			if (!next) throw new Error('Unexpected request')
			return new Response(JSON.stringify(next.body), { status: next.status ?? 200 })
		})
		vi.stubGlobal('fetch', fetchMock)
		return fetchMock
	}

	const urlOf = (call: unknown[]) => new URL(call[0] as string)

	it('pages through records and sends the query', async () => {
		const fetchMock = stubFetch([
			{ body: { records: [{ id: 'rec1', createdTime: '', fields: {} }], offset: 'next' } },
			{ body: { records: [{ id: 'rec2', createdTime: '', fields: {} }] } },
		])
		const client = new AirtableClient('tok', 'appAbCdEfGhIjKlMn')
		const records = await client.listRecords('My Table', {
			view: 'Grid',
			filterByFormula: '{A}=1',
			fields: ['A', 'B'],
			maxRecords: 150,
		})

		expect(records.map((r) => r.id)).toEqual(['rec1', 'rec2'])
		const first = urlOf(fetchMock.mock.calls[0])
		expect(first.pathname).toBe('/v0/appAbCdEfGhIjKlMn/My%20Table')
		expect(first.searchParams.get('pageSize')).toBe('100')
		expect(first.searchParams.get('view')).toBe('Grid')
		expect(first.searchParams.getAll('fields[]')).toEqual(['A', 'B'])
		expect(urlOf(fetchMock.mock.calls[1]).searchParams.get('offset')).toBe('next')
		const init = (fetchMock.mock.calls[0] as unknown[])[1] as RequestInit
		expect((init.headers as Record<string, string>).Authorization).toBe('Bearer tok')
	})

	it('sends updates as JSON', async () => {
		const fetchMock = stubFetch([{ body: { id: 'rec1', createdTime: '', fields: { A: 1 } } }])
		const client = new AirtableClient('tok', 'appAbCdEfGhIjKlMn')
		await client.updateRecord('T', 'rec1', { A: 1 }, true)

		const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
		expect(url).toBe('https://api.airtable.com/v0/appAbCdEfGhIjKlMn/T/rec1')
		expect(init.method).toBe('PATCH')
		expect(JSON.parse(init.body as string)).toEqual({ fields: { A: 1 }, typecast: true })
	})

	it('throws AirtableError on failure and keeps working afterwards', async () => {
		stubFetch([
			{ status: 401, body: { error: { type: 'AUTHENTICATION_REQUIRED', message: 'No' } } },
			{ body: { id: 'usr1' } },
		])
		const client = new AirtableClient('tok', 'appAbCdEfGhIjKlMn')
		const err = await client.whoami().catch((e: unknown) => e)
		expect(err).toBeInstanceOf(AirtableError)
		expect((err as AirtableError).isAuth).toBe(true)
		await expect(client.whoami()).resolves.toEqual({ id: 'usr1' })
	})

	it('spaces requests to stay within the rate limit', async () => {
		stubFetch([{ body: { id: 'a' } }, { body: { id: 'b' } }, { body: { id: 'c' } }])
		const client = new AirtableClient('tok', 'appAbCdEfGhIjKlMn')
		const start = Date.now()
		await Promise.all([client.whoami(), client.whoami(), client.whoami()])
		expect(Date.now() - start).toBeGreaterThanOrEqual(400)
	})

	it('rejects requests after destroy', async () => {
		stubFetch([])
		const client = new AirtableClient('tok', 'appAbCdEfGhIjKlMn')
		client.destroy()
		await expect(client.whoami()).rejects.toThrow('Connection closed')
	})
})
