// Tipos mínimos para o teste (test/lancamento.test.ts) importar o gerador de pacote, que é JavaScript.
export function gerarSha256(raiz: string): string;
export function gerarSkill(raiz: string): string[];
export function gerarPluginZip(raiz: string): { versao: string; sha256: string; arquivos: string[] };
export function gravarMarketplace(raiz: string, versao: string, sha256: string): void;
export function tagExiste(raiz: string, versao: string): boolean;
export function gerarArquivosDaRelease(
  raiz: string,
  opcoes?: { marketplace?: boolean },
): { hash: string; arquivos: string[]; plugin: { versao: string; sha256: string; arquivos: string[] }; marketplaceEscrito: boolean };
