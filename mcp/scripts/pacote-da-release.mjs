// Gera os quatro arquivos de uma release em mcp/: o .mcpb (npm run pack, feito antes por quem
// chama), o .sha256, o .skill e o instagram-plugin.zip; numa versão ainda sem tag, também o
// .claude-plugin/marketplace.json da raiz (com a versão e o SHA-256 do zip).
//
// Rodar: npm run pacote-da-release   (roda o npm run pack e depois este script)

import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ARQUIVOS_DA_RELEASE } from "./lancamento/conferencia.mjs";
import { gerarArquivosDaRelease } from "./lancamento/pacote.mjs";

const RAIZ = resolve(join(dirname(fileURLToPath(import.meta.url)), "../.."));
const { hash, arquivos, plugin, marketplaceEscrito } = gerarArquivosDaRelease(RAIZ);
console.log(`SHA-256 do .mcpb: ${hash}`);
console.log(`Skill empacotada: ${arquivos.length} arquivos`);
console.log(`Plugin empacotado: ${plugin.arquivos.length} arquivos, SHA-256 ${plugin.sha256}`);
console.log(
  marketplaceEscrito
    ? `.claude-plugin/marketplace.json reescrito para a versão ${plugin.versao} (entra no commit da release)`
    : `.claude-plugin/marketplace.json não mudou: a v${plugin.versao} já tem tag (ele aponta para o zip publicado)`,
);
console.log(`Arquivos da release:\n${ARQUIVOS_DA_RELEASE.map((a) => `  ${a}`).join("\n")}`);
