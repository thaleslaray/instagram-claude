// Gera os arquivos da release que não saem do `npm run pack`: o .sha256 do .mcpb, o .skill e o zip do plugin
// (com o marketplace.json da raiz apontando para ele).
// O .skill é um zip cuja raiz é a pasta instagram-app-meta/ com o conteúdo de skill/ (SKILL.md e
// references/), sem .DS_Store nem .gitignore. O zip do plugin tem a raiz do plugin no topo e é reproduzível
// (datas fixas, ordem fixa): o mesmo build dá o mesmo SHA-256. Usa o `zip` do sistema; sem dependência nova.

import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { marketplaceJson, montarPlugin } from "../plugin.mjs";
import { arquivosDaSkill, CAMINHO_MARKETPLACE, CAMINHO_PACOTE, CAMINHO_PLUGIN_ZIP, CAMINHO_SHA256, CAMINHO_SKILL_ZIP, NOME_DA_SKILL, NOME_PACOTE, sha256Arquivo } from "./conferencia.mjs";

/** Grava mcp/instagram-mcp.mcpb.sha256 com uma linha: "<sha256>  instagram-mcp.mcpb". */
export function gerarSha256(raiz) {
  const pacote = join(raiz, CAMINHO_PACOTE);
  if (!existsSync(pacote)) throw new Error(`${CAMINHO_PACOTE} não existe; rode npm run pack antes`);
  const hash = sha256Arquivo(pacote);
  writeFileSync(join(raiz, CAMINHO_SHA256), `${hash}  ${NOME_PACOTE}\n`);
  return hash;
}

/** Grava mcp/instagram-app-meta.skill a partir de skill/. Devolve a lista de arquivos empacotados. */
export function gerarSkill(raiz) {
  const origem = join(raiz, "skill");
  const arquivos = arquivosDaSkill(origem);
  if (!arquivos.includes("SKILL.md")) throw new Error("skill/SKILL.md não existe");
  const destino = join(raiz, CAMINHO_SKILL_ZIP);
  const area = mkdtempSync(join(tmpdir(), "skill-pacote-"));
  try {
    for (const arq of arquivos) {
      const para = join(area, NOME_DA_SKILL, arq);
      mkdirSync(dirname(para), { recursive: true });
      cpSync(join(origem, arq), para);
    }
    rmSync(destino, { force: true }); // o zip atualiza um arquivo existente em vez de recriar
    execFileSync("zip", ["-q", "-X", "-D", destino, ...arquivos.map((a) => `${NOME_DA_SKILL}/${a}`)], { cwd: area, stdio: ["ignore", "pipe", "pipe"] });
  } finally {
    rmSync(area, { recursive: true, force: true });
  }
  return arquivos;
}

// Data fixa de todo arquivo do zip do plugin, para o SHA-256 depender só do conteúdo.
const DATA_FIXA = new Date("2020-01-01T00:00:00Z");

/** Grava mcp/instagram-plugin.zip a partir do build (mcp/mcpb/server/index.mjs) e de skill/. Devolve versão e SHA-256. */
export function gerarPluginZip(raiz) {
  const area = mkdtempSync(join(tmpdir(), "plugin-pacote-"));
  try {
    const pasta = join(area, "plugin");
    const { versao, arquivos } = montarPlugin({ raiz, saida: pasta });
    const tocar = (dir) => {
      for (const nome of readdirSync(dir)) {
        const completo = join(dir, nome);
        if (statSync(completo).isDirectory()) tocar(completo);
        utimesSync(completo, DATA_FIXA, DATA_FIXA);
      }
    };
    tocar(pasta);
    const destino = join(raiz, CAMINHO_PLUGIN_ZIP);
    rmSync(destino, { force: true });
    execFileSync("zip", ["-q", "-X", "-D", destino, ...arquivos.map((a) => a.split("\\").join("/")).sort()], { cwd: pasta, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, TZ: "UTC" } });
    return { versao, sha256: sha256Arquivo(destino), arquivos };
  } finally {
    rmSync(area, { recursive: true, force: true });
  }
}

/** Grava o marketplace.json da raiz com a versão e o SHA-256 do zip do plugin. */
export function gravarMarketplace(raiz, versao, sha256) {
  const caminho = join(raiz, CAMINHO_MARKETPLACE);
  mkdirSync(dirname(caminho), { recursive: true });
  writeFileSync(caminho, `${JSON.stringify(marketplaceJson(versao, sha256), null, 2)}\n`);
}

/** A tag vX.Y.Z já existe neste clone? (Versão já publicada: o marketplace.json aponta para ela e não muda mais.) */
export function tagExiste(raiz, versao) {
  try {
    return execFileSync("git", ["tag", "-l", `v${versao}`], { cwd: raiz, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim() !== "";
  } catch {
    return false;
  }
}

/**
 * O .sha256, o .skill e o zip do plugin, a partir do .mcpb já empacotado. O marketplace.json da raiz só é reescrito numa
 * versão ainda sem tag (o preparar do lancar): numa versão já publicada ele aponta para o zip da release e não muda,
 * mesmo que o zip local saia diferente (`marketplace: true/false` força a escolha, para os testes).
 */
export function gerarArquivosDaRelease(raiz, { marketplace } = {}) {
  const hash = gerarSha256(raiz);
  const arquivos = gerarSkill(raiz);
  const plugin = gerarPluginZip(raiz);
  const escrever = marketplace ?? !tagExiste(raiz, plugin.versao);
  if (escrever) gravarMarketplace(raiz, plugin.versao, plugin.sha256);
  return { hash, arquivos, plugin, marketplaceEscrito: escrever };
}
