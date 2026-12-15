import type { CompanionPresetDefinitions, CompanionPresetSection } from '@companion-module/base'
import type ModuleInstance from './main.js'
import type { ModuleSchema } from './main.js'

export function UpdatePresets(self: ModuleInstance): void {
	const presets: CompanionPresetDefinitions<ModuleSchema> = {
		refresh: {
			type: 'simple',
			name: 'Refresh watched records',
			style: {
				text: 'Refresh\\nAirtable',
				size: 'auto',
				color: 0xffffff,
				bgcolor: 0x000000,
			},
			steps: [{ down: [{ actionId: 'refresh', options: {} }], up: [] }],
			feedbacks: [],
		},
	}

	for (const watched of self.watchedTables) {
		presets[`record_count_${watched.prefix}`] = {
			type: 'simple',
			name: `${watched.table} record count`,
			style: {
				text: `${watched.table}\\n$(${self.label}:${watched.prefix}_record_count)`,
				size: 'auto',
				color: 0xffffff,
				bgcolor: 0x000000,
			},
			steps: [],
			feedbacks: [],
		}
	}

	const structure: CompanionPresetSection<ModuleSchema>[] = [
		{
			id: 'watched',
			name: 'Watched tables',
			definitions: Object.keys(presets),
		},
	]

	self.setPresetDefinitions(structure, presets)
}
