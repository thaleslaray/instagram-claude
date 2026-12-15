// Conferência de lançamento: função pura que olha uma árvore (o repositório ou um tarball
// extraído da tag) e devolve a lista de problemas. Não toca rede nem git.
//
// O instalador baixa da ÚLTIMA release (releases/latest/download) e o INSTALL e o README valem
// direto da main. Por isso tudo o que dá para errar (versão torta, skill errada, contagem de
// etapas, pacote da release) é conferido ANTES de publicar, e nenhum texto carrega versão.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

export const NOME_DA_SKILL = "instagram-app-meta";
export const NOME_PACOTE = "instagram-mcp.mcpb";
export const NOME_SHA256 = "instagram-mcp.mcpb.sha256";
export const NOME_SKILL_ZIP = "instagram-app-meta.skill";
export const CAMINHO_PACOTE = `mcp/${NOME_PACOTE}`;
export const CAMINHO_SHA256 = `mcp/${NOME_SHA256}`;
export const CAMINHO_SKILL_ZIP = `mcp/${NOME_SKILL_ZIP}`;
/** O plugin do Claude Code: a raiz do plugin no topo do zip (.claude-plugin/plugin.json, .mcp.json, server/, skills/). */
export const NOME_PLUGIN_ZIP = "instagram-plugin.zip";
export const CAMINHO_PLUGIN_ZIP = `mcp/${NOME_PLUGIN_ZIP}`;
/** Os quatro arquivos de uma release, na ordem em que sobem. */
export const ARQUIVOS_DA_RELEASE = [CAMINHO_PACOTE, CAMINHO_SHA256, CAMINHO_SKILL_ZIP, CAMINHO_PLUGIN_ZIP];
/** O repositório público, que é também o marketplace do plugin. */
export const REPOSITORIO = "thaleslaray/instagram-claude";
export const NOME_DO_MARKETPLACE = "instagram-claude";
export const NOME_DO_PLUGIN = "instagram";
/** O marketplace.json da raiz: versionado no git, só muda pelo lancar (preparar reescreve, publicar commita). */
export const CAMINHO_MARKETPLACE = ".claude-plugin/marketplace.json";

/** O endereço do zip do plugin anexado à release vX.Y.Z (a tag não se move, então o endereço também não). */
export function urlDoPluginZip(versao) {
  return `https://github.com/${REPOSITORIO}/releases/download/v${versao}/${NOME_PLUGIN_ZIP}`;
}
/** Nomes que não entram no .skill (lixo do Finder e o .gitignore da pasta). */
export const IGNORADOS_NA_SKILL = [".DS_Store", ".gitignore"];
const BASE_LATEST = "releases/latest/download";
const SEMVER = /^\d+\.\d+\.\d+$/;
// x.y.z solto no texto. O `@` na frente é fixação de pacote (mcpb@2.1.2), não versão do projeto.
const VERSAO_NO_TEXTO = /(?<![\w.@])v?(\d+\.\d+\.\d+)(?!\w|\.\d)/g;

const ler = (raiz, caminho) => readFileSync(join(raiz, caminho), "utf8");
const existe = (raiz, caminho) => existsSync(join(raiz, caminho));

function linhaDe(texto, indice) {
  return texto.slice(0, indice).split("\n").length;
}

/** Lê um JSON; devolve [objeto, null] ou [null, problema]. */
function lerJson(raiz, caminho) {
  if (!existe(raiz, caminho)) return [null, `${caminho}: arquivo não existe`];
  try {
    return [JSON.parse(ler(raiz, caminho)), null];
  } catch (erro) {
    return [null, `${caminho}: JSON inválido (${erro.message})`];
  }
}

/** Lê todos os arquivos de texto de uma pasta, recursivamente. Devolve caminhos relativos à raiz. */
function arquivosDe(raiz, pasta) {
  const saida = [];
  const andar = (dir) => {
    for (const nome of readdirSync(dir)) {
      const completo = join(dir, nome);
      if (statSync(completo).isDirectory()) andar(completo);
      else saida.push(relative(raiz, completo));
    }
  };
  if (existe(raiz, pasta)) andar(join(raiz, pasta));
  return saida;
}

// ---------------------------------------------------------------------------------------------
// Versão

/** A versão de referência: a do mcp/package.json (ou null se não der para ler). */
export function versaoDoPacote(raiz) {
  const [pacote] = lerJson(raiz, "mcp/package.json");
  return pacote?.version ?? null;
}

/** Cada item: onde a versão mora e como ler. Devolve a versão achada (ou null) e um problema opcional. */
function leitoresDeVersao(raiz) {
  const json = (caminho, pegar) => () => {
    const [obj, problema] = lerJson(raiz, caminho);
    return problema ? { problema } : { versao: pegar(obj) };
  };
  const regex = (caminho, re, rotulo) => () => {
    if (!existe(raiz, caminho)) return { problema: `${caminho}: arquivo não existe` };
    const achou = ler(raiz, caminho).match(re);
    return achou ? { versao: achou[1] } : { problema: `${caminho}: não achei ${rotulo}` };
  };
  return [
    ["mcp/package.json", json("mcp/package.json", (o) => o.version)],
    ["mcp/package-lock.json (versão do arquivo)", json("mcp/package-lock.json", (o) => o.version)],
    ["mcp/package-lock.json (packages[\"\"])", json("mcp/package-lock.json", (o) => o.packages?.[""]?.version)],
    ["mcp/mcpb/manifest.json", json("mcp/mcpb/manifest.json", (o) => o.version)],
    ["mcp/src/versao.ts (VERSAO_SERVIDOR)", regex("mcp/src/versao.ts", /VERSAO_SERVIDOR\s*=\s*"([^"]+)"/, "VERSAO_SERVIDOR")],
    ["webhook-fila/package.json (versão do Worker)", json("webhook-fila/package.json", (o) => o.version)],
    ["webhook-fila/package-lock.json (versão do arquivo)", json("webhook-fila/package-lock.json", (o) => o.version)],
    ["webhook-fila/package-lock.json (packages[\"\"])", json("webhook-fila/package-lock.json", (o) => o.packages?.[""]?.version)],
    ["webhook-fila/src/versao.ts (VERSAO_DO_WORKER)", regex("webhook-fila/src/versao.ts", /VERSAO_DO_WORKER\s*=\s*"([^"]+)"/, "VERSAO_DO_WORKER")],
    ["mcp/test/manifest.test.ts", regex("mcp/test/manifest.test.ts", /manifesto\.version,\s*"([^"]+)"/, 'assert.equal(manifesto.version, "X.Y.Z")')],
  ];
}

export function conferirVersaoUnica(raiz) {
  const problemas = [];
  const achadas = [];
  for (const [rotulo, ler1] of leitoresDeVersao(raiz)) {
    const { versao, problema } = ler1();
    if (problema) problemas.push(problema);
    else if (typeof versao !== "string" || !SEMVER.test(versao)) problemas.push(`${rotulo}: versão ilegível (${JSON.stringify(versao)}), esperava X.Y.Z`);
    else achadas.push([rotulo, versao]);
  }
  const referencia = achadas.find(([rotulo]) => rotulo === "mcp/package.json")?.[1] ?? achadas[0]?.[1];
  for (const [rotulo, versao] of achadas) {
    if (versao !== referencia) problemas.push(`${rotulo}: versão ${versao}, esperava ${referencia} (a do mcp/package.json, a do conector)`);
  }
  return problemas;
}

// ---------------------------------------------------------------------------------------------
// INSTALL e README sem versão, baixando da última release

export function conferirTextosSemVersao(raiz) {
  const problemas = [];
  const proibidos = [
    [/releases\/download\/v/g, "releases/download/v (endereço preso a uma tag)"],
    [/archive\/refs\/tags/g, "archive/refs/tags (tarball de uma tag)"],
    [/\/blob\/v/g, "blob/v (link preso a uma tag)"],
    [/raw\.githubusercontent\.com\/[^/\s]+\/[^/\s]+\/v\d/g, "raw.githubusercontent.com/.../v (link preso a uma tag)"],
  ];
  for (const arquivo of ["INSTALL.md", "README.md"]) {
    if (!existe(raiz, arquivo)) {
      problemas.push(`${arquivo}: arquivo não existe`);
      continue;
    }
    const texto = ler(raiz, arquivo);
    for (const achou of texto.matchAll(VERSAO_NO_TEXTO)) {
      problemas.push(`${arquivo}, linha ${linhaDe(texto, achou.index)}: versão ${achou[0]}, esperava nenhuma versão do projeto no texto (vale a última release)`);
    }
    for (const [re, rotulo] of proibidos) {
      for (const achou of texto.matchAll(re)) problemas.push(`${arquivo}, linha ${linhaDe(texto, achou.index)}: ${rotulo}, esperava ${BASE_LATEST}/ ou a main`);
    }
  }

  if (existe(raiz, "INSTALL.md")) {
    const texto = ler(raiz, "INSTALL.md");
    // Os endereços podem estar por extenso ou numa variável BASE="...releases/latest/download".
    const bases = [...texto.matchAll(/\bBASE="([^"]+)"/g)].map((m) => m[1]);
    const baseLatest = bases.some((b) => b.replace(/\/+$/, "").endsWith(BASE_LATEST));
    // 0.12.1: a skill chega pelo plugin; o INSTALL só baixa da release a extensão opcional (o .mcpb e o .sha256).
    for (const nome of [NOME_PACOTE, NOME_SHA256]) {
      const porExtenso = new RegExp(`${esc(BASE_LATEST)}/${esc(nome)}(?![\\w.])`).test(texto);
      const porBase = baseLatest && new RegExp(`\\$BASE/${esc(nome)}(?![\\w.])`).test(texto);
      if (!porExtenso && !porBase) problemas.push(`INSTALL.md: não achei o endereço ${BASE_LATEST}/${nome}`);
    }
    if (/\b[0-9a-f]{64}\b/.test(texto)) problemas.push("INSTALL.md: tem um SHA-256 escrito; o hash vem do arquivo .sha256 da release, esperava nenhum hash no texto");
  }

  if (existe(raiz, "README.md")) {
    const texto = ler(raiz, "README.md");
    if (!/raw\.githubusercontent\.com\/thaleslaray\/instagram-claude\/main\/INSTALL\.md/.test(texto)) {
      problemas.push("README.md: não achei a URL do INSTALL.md na main (raw.githubusercontent.com/thaleslaray/instagram-claude/main/INSTALL.md)");
    }
  }
  return problemas;
}

const esc = (texto) => texto.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// ---------------------------------------------------------------------------------------------
// Skill certa

export function conferirSkillCerta(raiz) {
  const problemas = [];
  if (!existe(raiz, "skill/SKILL.md")) return ["skill/SKILL.md: arquivo não existe"];
  const skill = ler(raiz, "skill/SKILL.md");
  const frontmatter = skill.match(/^---\n([\s\S]*?)\n---/);
  const nome = frontmatter?.[1].match(/^name:\s*(.+?)\s*$/m)?.[1];
  if (nome !== NOME_DA_SKILL) {
    problemas.push(`skill/SKILL.md: frontmatter com name: ${nome ?? "(ausente)"}, esperava name: ${NOME_DA_SKILL}`);
  }
  const alvos = [...arquivosDe(raiz, "skill"), "README.md", "INSTALL.md"].filter((c) => existe(raiz, c));
  for (const caminho of alvos) {
    const achou = ler(raiz, caminho).match(/manycraft/i);
    if (achou) problemas.push(`${caminho}: contém "${achou[0]}", esperava nenhuma menção ao ManyCraft (a skill dele mora no repositório do ManyCraft)`);
  }
  return problemas;
}

// ---------------------------------------------------------------------------------------------
// Etapas da skill

/** Lê os arquivos de etapa: [{ arquivo, numero, titulo, numeroDoTitulo, opcional }]. */
function lerEtapas(raiz) {
  const pasta = "skill/references";
  return arquivosDe(raiz, pasta)
    .map((caminho) => caminho.split("/").pop())
    .filter((nome) => /^etapa-\d+-.*\.md$/.test(nome))
    .sort()
    .map((arquivo) => {
      const texto = ler(raiz, `${pasta}/${arquivo}`);
      const titulo = texto.match(/^# Etapa (\d+)(.*)$/m);
      return {
        arquivo,
        numero: Number(arquivo.match(/^etapa-(\d+)-/)[1]),
        numeroDoTitulo: titulo ? Number(titulo[1]) : null,
        opcional: titulo ? /\(opcional\)/i.test(titulo[2]) : false,
      };
    });
}

export function conferirEtapasDaSkill(raiz) {
  const problemas = [];
  const etapas = lerEtapas(raiz);
  if (etapas.length === 0) problemas.push("skill/references: nenhum arquivo etapa-NN-*.md");

  const vistos = new Set();
  etapas.forEach((e) => {
    if (vistos.has(e.numero)) problemas.push(`skill/references/${e.arquivo}: número ${e.numero} repetido, esperava um arquivo por etapa`);
    vistos.add(e.numero);
    if (e.numeroDoTitulo === null) problemas.push(`skill/references/${e.arquivo}: sem título "# Etapa N", esperava "# Etapa ${e.numero}"`);
    else if (e.numeroDoTitulo !== e.numero) problemas.push(`skill/references/${e.arquivo}: título "# Etapa ${e.numeroDoTitulo}", esperava "# Etapa ${e.numero}" (o número do arquivo)`);
  });
  const numeros = [...vistos].sort((a, b) => a - b);
  for (let i = 0; i < numeros.length; i++) {
    if (numeros[i] !== i) {
      problemas.push(`skill/references: faltou a etapa ${i} (achei ${numeros.map((n) => String(n).padStart(2, "0")).join(", ")}), esperava números contíguos a partir de 00`);
      break;
    }
  }

  if (!existe(raiz, "skill/SKILL.md")) return problemas;
  const skill = ler(raiz, "skill/SKILL.md");

  // Tabela de etapas do SKILL.md: "| N | Nome | `references/etapa-NN-x.md` | Onde |"
  const naTabela = [...skill.matchAll(/^\|\s*(\d+)\s*\|[^\n]*?`references\/(etapa-[^`\s]+\.md)`/gm)].map((m) => ({ numero: Number(m[1]), arquivo: m[2] }));
  const reais = new Map(etapas.map((e) => [e.arquivo, e.numero]));
  for (const t of naTabela) {
    if (!reais.has(t.arquivo)) problemas.push(`skill/SKILL.md: a tabela lista ${t.arquivo}, que não existe em skill/references`);
    else if (reais.get(t.arquivo) !== t.numero) problemas.push(`skill/SKILL.md: a tabela lista ${t.arquivo} como etapa ${t.numero}, esperava ${reais.get(t.arquivo)}`);
  }
  const listados = new Set(naTabela.map((t) => t.arquivo));
  for (const e of etapas) {
    if (!listados.has(e.arquivo)) problemas.push(`skill/SKILL.md: a tabela de etapas não lista ${e.arquivo}`);
  }
  if (new Set(naTabela.map((t) => t.arquivo)).size !== naTabela.length) problemas.push("skill/SKILL.md: a tabela de etapas lista o mesmo arquivo mais de uma vez");

  // Todo caminho references/... citado existe.
  for (const achou of skill.matchAll(/references\/[A-Za-z0-9_.-]*[A-Za-z0-9_]/g)) {
    if (!existe(raiz, `skill/${achou[0]}`)) problemas.push(`skill/SKILL.md, linha ${linhaDe(skill, achou.index)}: cita ${achou[0]}, que não existe`);
  }
  return problemas;
}

// ---------------------------------------------------------------------------------------------
// Contagem de etapas igual em todo lugar

/** O que os arquivos reais dizem: { maxObrigatoria, obrigatorias, opcionais }. */
function contagemReal(raiz) {
  const etapas = lerEtapas(raiz);
  const opcionais = etapas.filter((e) => e.opcional).map((e) => e.numero);
  const obrigatorias = etapas.filter((e) => !e.opcional).map((e) => e.numero);
  return { etapas, opcionais, obrigatorias, maxObrigatoria: Math.max(...obrigatorias, -1), maxGeral: Math.max(...etapas.map((e) => e.numero), -1) };
}

/** Como cada contagem de opcionais aparece nas frases: 1 ("mais uma opcional") ou 2 ("mais duas opcionais"). */
function formasDeOpcionais(opcionais) {
  if (opcionais.length === 1) {
    const [n] = opcionais;
    return {
      sufixoDoIntervalo: `e a ${n} opcional`,
      reIntervalo: "(\\d+) a (\\d+), e a (\\d+) opcional",
      contagemSkill: "etapas, mais uma opcional",
      contagemReadme: "etapas e uma opcional",
    };
  }
  const [n1, n2] = opcionais;
  return {
    sufixoDoIntervalo: `e as opcionais ${n1} e ${n2}`,
    reIntervalo: "(\\d+) a (\\d+), e as opcionais (\\d+) e (\\d+)",
    contagemSkill: "etapas, mais duas opcionais",
    contagemReadme: "etapas e duas opcionais",
  };
}

export function conferirContagemDeEtapas(raiz) {
  const problemas = [];
  const real = contagemReal(raiz);
  if (real.etapas.length === 0) return problemas; // já acusado na regra 4
  if (real.opcionais.length < 1 || real.opcionais.length > 2) {
    // Sem saber quais são as opcionais não há frase esperada para comparar: para aqui.
    const quais = real.opcionais.length ? ` (etapas ${real.opcionais.join(", ")})` : "";
    const esperado = real.opcionais.length === 0 ? "esperava 1 ou 2" : "só 1 ou 2 são suportadas";
    problemas.push(`skill/references: ${real.opcionais.length} etapas com "(opcional)" no título${quais}, ${esperado}; as frases de contagem não foram conferidas`);
    return problemas;
  }
  const opcionais = real.opcionais;
  const qtd = real.obrigatorias.length;
  const forma = formasDeOpcionais(opcionais);
  const esperadoDoIntervalo = `0 a ${real.maxObrigatoria}, ${forma.sufixoDoIntervalo}`;

  // O que cada arquivo promete. [arquivo, [rótulo, regex que captura os números]]
  const frases = {
    "skill/SKILL.md": [
      ["título", new RegExp(`^## As etapas \\(${forma.reIntervalo}\\)`, "m"), "range"],
      ["contagem", new RegExp(`\\b(\\d+) ${forma.contagemSkill}`, "g"), "qtd"],
    ],
    "INSTALL.md": [
      ["intervalo", new RegExp(`etapas ${forma.reIntervalo}`, "g"), "range"],
      ["contagem", new RegExp(`\\b(\\d+) ${forma.contagemSkill}`, "g"), "qtd"],
    ],
    "README.md": [["contagem", new RegExp(`\\b(\\d+) ${forma.contagemReadme}`, "g"), "qtd"]],
  };
  for (const [arquivo, regras] of Object.entries(frases)) {
    if (!existe(raiz, arquivo)) continue;
    const texto = ler(raiz, arquivo);
    for (const [rotulo, re, tipo] of regras) {
      const achados = [...texto.matchAll(re.global ? re : new RegExp(re.source, `${re.flags}g`))];
      if (achados.length === 0) {
        const artigo = rotulo === "contagem" ? "da" : "do";
        const esperada = tipo === "range" ? `"${esperadoDoIntervalo}"` : `"${qtd} ${arquivo === "README.md" ? forma.contagemReadme : forma.contagemSkill}"`;
        problemas.push(`${arquivo}: não achei a frase ${artigo} ${rotulo} das etapas (esperava ${esperada})`);
        continue;
      }
      for (const m of achados) {
        const linha = linhaDe(texto, m.index);
        if (tipo === "range") {
          const [de, ate, ...ops] = m.slice(1).map(Number);
          if (de !== 0 || ate !== real.maxObrigatoria || ops.join(",") !== opcionais.join(",")) {
            problemas.push(`${arquivo}, linha ${linha}: diz "${m[0]}", esperava "${arquivo === "skill/SKILL.md" ? "## As etapas (" : "etapas "}${esperadoDoIntervalo}" pelos arquivos de skill/references`);
          }
        } else if (Number(m[1]) !== qtd) {
          problemas.push(`${arquivo}, linha ${linha}: diz "${m[0]}", esperava ${qtd} etapas pelos arquivos de skill/references`);
        }
      }
    }
  }

  // Toda menção "etapa N" / "etapas N a M" em INSTALL e README cai dentro do intervalo real.
  for (const arquivo of ["INSTALL.md", "README.md"]) {
    if (!existe(raiz, arquivo)) continue;
    const texto = ler(raiz, arquivo);
    for (const m of texto.matchAll(/\b[Ee]tapas? (\d+)(?: a (\d+))?/g)) {
      for (const n of [m[1], m[2]].filter(Boolean).map(Number)) {
        if (n < 0 || n > real.maxGeral) problemas.push(`${arquivo}, linha ${linhaDe(texto, m.index)}: cita a etapa ${n} ("${m[0]}"), mas as etapas reais vão de 0 a ${real.maxGeral}`);
      }
    }
    // Links para a skill apontam para arquivo que existe.
    for (const m of texto.matchAll(/\]\((skill\/[^)\s#]*)/g)) {
      if (!existe(raiz, m[1])) problemas.push(`${arquivo}, linha ${linhaDe(texto, m.index)}: link para ${m[1]}, que não existe`);
    }
  }
  return problemas;
}

// ---------------------------------------------------------------------------------------------
// Pacote da release: .mcpb, .sha256, .skill e o zip do plugin (com o marketplace.json da raiz)

export function sha256Arquivo(caminho) {
  return createHash("sha256").update(readFileSync(caminho)).digest("hex");
}

/** Arquivos de uma pasta (recursivo), em caminhos relativos com "/", sem os nomes ignorados na skill. */
export function arquivosDaSkill(pasta) {
  const saida = [];
  const andar = (dir) => {
    for (const nome of readdirSync(dir).sort()) {
      if (IGNORADOS_NA_SKILL.includes(nome)) continue;
      const completo = join(dir, nome);
      if (statSync(completo).isDirectory()) andar(completo);
      else saida.push(relative(pasta, completo).split(sep).join("/"));
    }
  };
  andar(pasta);
  return saida;
}

/**
 * Compara o .skill com uma pasta skill/: mesmos arquivos e mesmo conteúdo (hash de cada um), todos
 * sob a pasta instagram-app-meta/. Devolve os problemas.
 */
export function conferirSkillEmpacotada(zip, pastaSkill, rotulo = CAMINHO_SKILL_ZIP, prefixo = `${NOME_DA_SKILL}/`, { soOPrefixo = false } = {}) {
  let entradas;
  try {
    entradas = execFileSync("unzip", ["-Z1", zip], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
      .split("\n")
      .filter((e) => e && !e.endsWith("/"));
  } catch (erro) {
    return [`${rotulo}: não consegui abrir o zip (${String(erro.message).split("\n")[0]})`];
  }
  const problemas = [];
  const noZip = new Map();
  for (const entrada of entradas) {
    if (entrada.split("/").includes("..")) problemas.push(`${rotulo}: ${entrada} sai da pasta do zip`);
    else if (!entrada.startsWith(prefixo)) {
      if (!soOPrefixo) problemas.push(`${rotulo}: ${entrada} fora da pasta ${prefixo}, esperava tudo dentro dela`);
    } else noZip.set(entrada.slice(prefixo.length), entrada);
  }
  const esperados = existsSync(pastaSkill) ? arquivosDaSkill(pastaSkill) : [];
  for (const arq of esperados) if (!noZip.has(arq)) problemas.push(`${rotulo}: falta ${prefixo}${arq}, que está em skill/`);
  for (const arq of noZip.keys()) if (!esperados.includes(arq)) problemas.push(`${rotulo}: tem ${prefixo}${arq}, que não está em skill/ (ou é um nome ignorado: ${IGNORADOS_NA_SKILL.join(", ")})`);
  for (const arq of esperados) {
    if (!noZip.has(arq)) continue;
    try {
      const dentro = execFileSync("unzip", ["-p", zip, noZip.get(arq)], { stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
      const hashDentro = createHash("sha256").update(dentro).digest("hex");
      const hashFora = sha256Arquivo(join(pastaSkill, arq));
      if (hashDentro !== hashFora) problemas.push(`${rotulo}: ${prefixo}${arq} tem conteúdo diferente de skill/${arq}`);
    } catch (erro) {
      problemas.push(`${rotulo}: não consegui ler ${prefixo}${arq} de dentro do zip (${String(erro.message).split("\n")[0]})`);
    }
  }
  return problemas;
}

export function conferirPacote(raiz, { exigirPacote = false } = {}) {
  const problemas = [];
  const pacote = join(raiz, CAMINHO_PACOTE);
  const arquivoSha = join(raiz, CAMINHO_SHA256);
  const zipSkill = join(raiz, CAMINHO_SKILL_ZIP);

  for (const caminho of ARQUIVOS_DA_RELEASE) {
    if (!existe(raiz, caminho) && exigirPacote) problemas.push(`${caminho}: arquivo não existe, esperava o que o npm run pacote-da-release gera`);
  }

  // .mcpb: manifest.json de dentro com a versão do projeto.
  if (existsSync(pacote)) {
    const versao = versaoDoPacote(raiz);
    try {
      const manifesto = JSON.parse(execFileSync("unzip", ["-p", pacote, "manifest.json"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }));
      if (manifesto.version !== versao) problemas.push(`${CAMINHO_PACOTE}: manifest.json de dentro tem versão ${manifesto.version}, esperava ${versao}`);
    } catch (erro) {
      problemas.push(`${CAMINHO_PACOTE}: não consegui ler manifest.json de dentro do zip (${String(erro.message).split("\n")[0]})`);
    }
  }

  // .sha256: uma linha "<sha256>  instagram-mcp.mcpb", com o hash real do .mcpb.
  if (existsSync(arquivoSha)) {
    const texto = readFileSync(arquivoSha, "utf8");
    const linha = texto.match(new RegExp(`^([0-9a-f]{64})  ${esc(NOME_PACOTE)}\\n?$`));
    if (!linha) problemas.push(`${CAMINHO_SHA256}: esperava uma linha "<sha256 de 64 hexadecimais>  ${NOME_PACOTE}", veio ${JSON.stringify(texto.slice(0, 120))}`);
    else if (existsSync(pacote)) {
      const hashReal = sha256Arquivo(pacote);
      if (hashReal !== linha[1]) problemas.push(`${CAMINHO_PACOTE}: SHA-256 ${hashReal}, esperava ${linha[1]} (o que está em ${NOME_SHA256})`);
    }
  }

  // .skill: os mesmos arquivos e conteúdos de skill/, sob instagram-app-meta/.
  if (existsSync(zipSkill)) problemas.push(...conferirSkillEmpacotada(zipSkill, join(raiz, "skill")));

  // Zip do plugin e o marketplace.json da raiz, que aponta para ele.
  const zipPlugin = join(raiz, CAMINHO_PLUGIN_ZIP);
  if (existsSync(zipPlugin)) problemas.push(...conferirPluginZip(zipPlugin, raiz));
  problemas.push(...conferirMarketplace(raiz, { exigirPacote }));
  return problemas;
}

const lerDoZip = (zip, entrada) => execFileSync("unzip", ["-p", zip, entrada], { stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });

/**
 * O zip do plugin: a raiz do plugin no topo, plugin.json sem `version` (ela mora no marketplace), .mcp.json com o servidor
 * em modo plugin, server/index.mjs igual ao do .mcpb (quando ele existe) e a skill igual à skill/.
 */
export function conferirPluginZip(zip, raiz, rotulo = CAMINHO_PLUGIN_ZIP) {
  let entradas;
  try {
    entradas = execFileSync("unzip", ["-Z1", zip], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).split("\n").filter((e) => e && !e.endsWith("/"));
  } catch (erro) {
    return [`${rotulo}: não consegui abrir o zip (${String(erro.message).split("\n")[0]})`];
  }
  const problemas = [];
  for (const obrigatoria of [".claude-plugin/plugin.json", ".mcp.json", "server/index.mjs", `skills/${NOME_DA_SKILL}/SKILL.md`]) {
    if (!entradas.includes(obrigatoria)) problemas.push(`${rotulo}: falta ${obrigatoria} no topo do zip`);
  }
  const permitidas = /^(\.claude-plugin\/plugin\.json|\.mcp\.json|server\/index\.mjs|README\.md|LICENSE|skills\/.+)$/;
  for (const e of entradas) if (!permitidas.test(e)) problemas.push(`${rotulo}: tem ${e}, que não faz parte do plugin`);
  if (entradas.includes(".claude-plugin/plugin.json")) {
    try {
      const manifesto = JSON.parse(lerDoZip(zip, ".claude-plugin/plugin.json").toString("utf8"));
      if (manifesto.name !== NOME_DO_PLUGIN) problemas.push(`${rotulo}: plugin.json com name ${JSON.stringify(manifesto.name)}, esperava "${NOME_DO_PLUGIN}"`);
      if ("version" in manifesto) problemas.push(`${rotulo}: plugin.json declara version (${manifesto.version}); a versão mora só na entrada do ${CAMINHO_MARKETPLACE}`);
    } catch (erro) {
      problemas.push(`${rotulo}: plugin.json ilegível (${String(erro.message).split("\n")[0]})`);
    }
  }
  if (entradas.includes(".mcp.json")) {
    try {
      const mcp = JSON.parse(lerDoZip(zip, ".mcp.json").toString("utf8"));
      const servidor = mcp.mcpServers?.[NOME_DO_PLUGIN];
      if (!servidor) problemas.push(`${rotulo}: .mcp.json sem o servidor "${NOME_DO_PLUGIN}"`);
      else {
        if (servidor.env?.IG_INSTALACAO !== "plugin") problemas.push(`${rotulo}: .mcp.json sem IG_INSTALACAO=plugin`);
        if (!servidor.args?.some((a) => a === "${CLAUDE_PLUGIN_ROOT}/server/index.mjs")) problemas.push(`${rotulo}: .mcp.json não roda \${CLAUDE_PLUGIN_ROOT}/server/index.mjs`);
        if (/IG_TOKEN"|EAA[A-Za-z0-9]{20}/.test(JSON.stringify(mcp))) problemas.push(`${rotulo}: .mcp.json não pode levar token`);
      }
    } catch (erro) {
      problemas.push(`${rotulo}: .mcp.json ilegível (${String(erro.message).split("\n")[0]})`);
    }
  }
  const pacote = join(raiz, CAMINHO_PACOTE);
  if (entradas.includes("server/index.mjs") && existsSync(pacote)) {
    try {
      const doPlugin = createHash("sha256").update(lerDoZip(zip, "server/index.mjs")).digest("hex");
      const doMcpb = createHash("sha256").update(lerDoZip(pacote, "server/index.mjs")).digest("hex");
      if (doPlugin !== doMcpb) problemas.push(`${rotulo}: server/index.mjs diferente do que está no ${NOME_PACOTE} (os dois saem do mesmo build)`);
    } catch (erro) {
      problemas.push(`${rotulo}: não consegui comparar server/index.mjs com o do ${NOME_PACOTE} (${String(erro.message).split("\n")[0]})`);
    }
  }
  problemas.push(...conferirSkillEmpacotada(zip, join(raiz, "skill"), rotulo, `skills/${NOME_DA_SKILL}/`, { soOPrefixo: true }));
  return problemas;
}

/**
 * O marketplace.json da raiz: um plugin `instagram` com fonte "archive" apontando para o zip da release da versão da
 * entrada, SHA-256 fixado e `version` na entrada. Com `exigirPacote` (o lancar), a versão da entrada é a do conector e o
 * SHA-256 é o do zip local. Sem ele (dia a dia), só a forma: entre releases a entrada aponta para a última release.
 */
export function conferirMarketplace(raiz, { exigirPacote = false } = {}) {
  if (!existe(raiz, CAMINHO_MARKETPLACE)) return exigirPacote ? [`${CAMINHO_MARKETPLACE}: arquivo não existe, esperava o que o npm run pacote-da-release gera`] : [];
  const [mkt, problema] = lerJson(raiz, CAMINHO_MARKETPLACE);
  if (problema) return [problema];
  const problemas = [];
  if (mkt.name !== NOME_DO_MARKETPLACE) problemas.push(`${CAMINHO_MARKETPLACE}: name ${JSON.stringify(mkt.name)}, esperava "${NOME_DO_MARKETPLACE}"`);
  const plugins = Array.isArray(mkt.plugins) ? mkt.plugins : [];
  if (plugins.length !== 1 || plugins[0]?.name !== NOME_DO_PLUGIN) {
    problemas.push(`${CAMINHO_MARKETPLACE}: esperava um plugin só, "${NOME_DO_PLUGIN}"`);
    return problemas;
  }
  const entrada = plugins[0];
  const versao = entrada.version;
  if (typeof versao !== "string" || !SEMVER.test(versao)) {
    problemas.push(`${CAMINHO_MARKETPLACE}: version da entrada ilegível (${JSON.stringify(versao)}), esperava X.Y.Z`);
    return problemas;
  }
  const fonte = entrada.source ?? {};
  if (fonte.source !== "archive") problemas.push(`${CAMINHO_MARKETPLACE}: fonte ${JSON.stringify(fonte.source)}, esperava "archive" (o zip da release)`);
  if (fonte.url !== urlDoPluginZip(versao)) problemas.push(`${CAMINHO_MARKETPLACE}: url ${JSON.stringify(fonte.url)}, esperava ${urlDoPluginZip(versao)}`);
  if (typeof fonte.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(fonte.sha256)) problemas.push(`${CAMINHO_MARKETPLACE}: sha256 ausente ou torto, esperava 64 hexadecimais`);
  if (exigirPacote) {
    const doConector = versaoDoPacote(raiz);
    if (versao !== doConector) problemas.push(`${CAMINHO_MARKETPLACE}: version ${versao}, esperava ${doConector} (a do conector)`);
    const zip = join(raiz, CAMINHO_PLUGIN_ZIP);
    if (existsSync(zip)) {
      const real = sha256Arquivo(zip);
      if (real !== fonte.sha256) problemas.push(`${CAMINHO_MARKETPLACE}: sha256 ${fonte.sha256}, esperava ${real} (o do ${CAMINHO_PLUGIN_ZIP})`);
    }
  }
  return problemas;
}

// ---------------------------------------------------------------------------------------------

/** As regras, na ordem em que aparecem no relatório. */
export const REGRAS = [
  ["1. versão única nos arquivos do pacote", (raiz) => conferirVersaoUnica(raiz)],
  ["2. INSTALL e README sem versão, baixando da última release", (raiz) => conferirTextosSemVersao(raiz)],
  ["3. skill certa (instagram-app-meta, sem ManyCraft)", (raiz) => conferirSkillCerta(raiz)],
  ["4. etapas da skill coerentes", (raiz) => conferirEtapasDaSkill(raiz)],
  ["5. contagem de etapas igual em todo lugar", (raiz) => conferirContagemDeEtapas(raiz)],
  ["6. pacote da release (.mcpb, .sha256, .skill e o plugin)", (raiz, opcoes) => conferirPacote(raiz, opcoes)],
];

/** Roda todas as regras e devolve a lista de problemas (vazia = tudo certo). */
export function conferirArvore(raiz, { exigirPacote = false } = {}) {
  return REGRAS.flatMap(([, regra]) => regra(raiz, { exigirPacote }));
}
