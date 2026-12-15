// Tipos mínimos para o teste (test/plugin.test.ts) importar a montagem do plugin, que é JavaScript.
export const NOME_DO_MARKETPLACE: string;
export const NOME_DO_PLUGIN: string;
export const REPOSITORIO_PUBLICO: string;
export const PASTA_DO_PLUGIN: string;
export function marketplaceJson(): Record<string, any>;
export function pluginJson(versao: string, comLicenca: boolean): Record<string, any>;
export function mcpJson(): Record<string, any>;
export function readmeDoPlugin(): string;
export function montarPlugin(opcoes?: { raiz?: string; saida?: string }): { versao: string; arquivos: string[] };
