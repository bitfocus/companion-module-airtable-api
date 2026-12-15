import type { CompanionVariableValue } from '@companion-module/base'
import type ModuleInstance from './main.js'

export type VariablesSchema = Record<string, CompanionVariableValue>

/**
 * @param recordVariables variable id -> name for the polled records, which change with the table
 */
export function UpdateVariableDefinitions(self: ModuleInstance, recordVariables: Record<string, string>): void {
	const definitions: Record<string, { name: string }> = {
		last_updated: { name: 'Time the watched records last changed' },
	}
	for (const [id, name] of Object.entries(recordVariables)) definitions[id] = { name }
	self.setVariableDefinitions(definitions)
}
