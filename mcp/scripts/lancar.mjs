// Lançamento de uma versão, em duas fases.
//
//   npm run lancar -- preparar 0.4.16
//   npm run lancar -- publicar 0.4.16 --notas "texto" [--simular]
//
// preparar: confere o ponto de partida, troca a versão nos 8 arquivos (5 do conector e 3 do Worker), roda o check,
//           gera os quatro arquivos da release UMA vez (.mcpb, .sha256, .skill e instagram-plugin.zip),
//           reescreve o .claude-plugin/marketplace.json da raiz (versão e SHA-256 do zip do plugin) e roda a
//           conferência. Não faz commit. INSTALL e README não mudam: não têm versão.
// publicar: confere que a árvore está como o preparar deixou, roda a conferência de novo
//           (sem empacotar), faz commit e tag, envia a TAG, cria a release com os quatro arquivos e só
//           então envia o main (o marketplace.json do main nunca aponta para um zip que ainda não existe),
//           e confere o que foi publicado: o tarball da tag, os quatro arquivos da última release e o
//           marketplace.json do main, pelo `gh`.
//
// O instalador baixa da ÚLTIMA release e a tag não se move: qualquer erro achado depois dela só
// se corrige com versão nova. Por isso a conferência vem antes, e a final olha o publicado.
//
// Todo comando externo passa por `externo()`: é o único ponto que o --simular intercepta.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ARQUIVOS_DA_RELEASE, CAMINHO_MARKETPLACE, CAMINHO_PLUGIN_ZIP, conferirArvore, NOME_PACOTE, NOME_PLUGIN_ZIP, NOME_SHA256, NOME_SKILL_ZIP, sha256Arquivo, urlDoPluginZip, versaoDoPacote } from "./lancamento/conferencia.mjs";

const RAIZ = resolve(join(dirname(fileURLToPath(import.meta.url)), "../.."));
const MCP = join(RAIZ, "mcp");
const REPO_PADRAO = "thaleslaray/instagram-claude";

// Os arquivos que o aumento de versão muda. INSTALL e README não entram: não carregam versão.
export const ARQUIVOS_DA_VERSAO = [
  "mcp/mcpb/manifest.json",
  "mcp/package-lock.json",
  "mcp/package.json",
  "mcp/src/versao.ts",
  "mcp/test/manifest.test.ts",
  // O Worker leva a mesma versão do conector: o conector compara os dois e avisa quando o Worker publicado está atrasado.
  "webhook-fila/package-lock.json",
  "webhook-fila/package.json",
  "webhook-fila/src/versao.ts",
];

/** O que o preparar deixa modificado além da versão: o marketplace.json da raiz, reescrito pelo pacote-da-release. */
export const ARQUIVOS_DO_PREPARAR = [...ARQUIVOS_DA_VERSAO, CAMINHO_MARKETPLACE];
/** O commit da release: o que o preparar deixou e o CHANGELOG. */
export const ARQUIVOS_DO_COMMIT = [...ARQUIVOS_DO_PREPARAR, "CHANGELOG.md"];

/** Falha esperada: a mensagem já diz o que houve. `desfazer` diz como voltar. */
class Falha extends Error {
  constructor(mensagem, desfazer) {
    super(mensagem);
    this.desfazer = desfazer;
  }
}

let simular = false;

// ---------------------------------------------------------------------------------------------
// Ponto único dos comandos externos

/**
 * Roda um comando. `escreve` marca o que muda git, GitHub ou disco de forma que o --simular
 * não deve fazer: com --simular, só imprime. `herdar` mostra a saída na tela.
 */
function externo(comando, args, { cwd = RAIZ, escreve = false, herdar = false, aparar = true } = {}) {
  if (escreve && simular) {
    console.log(`  [simulado] ${[comando, ...args].map(citar).join(" ")}`);
    return "";
  }
  try {
    const saida = execFileSync(comando, args, { cwd, encoding: "utf8", stdio: herdar ? "inherit" : ["ignore", "pipe", "pipe"] });
    return herdar ? "" : aparar ? saida.trim() : saida;
  } catch (erro) {
    const detalhe = herdar ? "" : `\n${String(erro.stderr || erro.stdout || erro.message).trim()}`;
    throw new Falha(`comando falhou: ${[comando, ...args].map(citar).join(" ")}${detalhe}`);
  }
}

const citar = (texto) => (/^[\w@%+=:,./-]+$/.test(texto) ? texto : JSON.stringify(texto));
const git = (...args) => externo("git", args);
// `git status --porcelain` começa com espaço em " M arquivo": não pode aparar.
const statusPorcelain = () => externo("git", ["status", "--porcelain"], { aparar: false }).split("\n").filter(Boolean);

// ---------------------------------------------------------------------------------------------
// Versões

const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;

export function ehSemver(texto) {
  return SEMVER.test(texto);
}

/** -1, 0 ou 1. */
export function compararVersoes(a, b) {
  const [pa, pb] = [a, b].map((v) => v.match(SEMVER).slice(1).map(Number));
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] < pb[i] ? -1 : 1;
  return 0;
}

function exigirVersaoNova(versao) {
  if (!ehSemver(versao)) throw new Falha(`versão "${versao}" inválida, esperava X.Y.Z (por exemplo 0.4.16)`);
}

// ---------------------------------------------------------------------------------------------
// Verificações de ponto de partida

function exigirMainLimpaEAtualizada({ exigirArvoreLimpa }) {
  const branch = git("rev-parse", "--abbrev-ref", "HEAD");
  if (branch !== "main") throw new Falha(`está na branch "${branch}", esperava main`);
  if (exigirArvoreLimpa) {
    const sujeira = statusPorcelain();
    if (sujeira.length) throw new Falha(`a árvore não está limpa:\n${sujeira.join("\n")}\nFaça commit ou descarte antes de preparar.`);
  }
  git("fetch", "origin");
  const local = git("rev-parse", "HEAD");
  const remoto = git("rev-parse", "origin/main");
  if (local !== remoto) throw new Falha(`main (${local.slice(0, 7)}) é diferente de origin/main (${remoto.slice(0, 7)}). Faça pull ou push antes.`);
}

function exigirTagLivre(versao) {
  const tag = `v${versao}`;
  if (git("tag", "-l", tag)) throw new Falha(`a tag ${tag} já existe aqui`);
  if (git("ls-remote", "--tags", "origin", `refs/tags/${tag}`)) throw new Falha(`a tag ${tag} já existe no remoto`);
}

// ---------------------------------------------------------------------------------------------
// Fase 1: preparar

/** Troca `de` por `para` num arquivo; `quantas` limita as primeiras ocorrências (0 = todas). */
function trocarNoArquivo(raiz, arquivo, de, para, { quantas = 0, exato = null } = {}) {
  const caminho = join(raiz, arquivo);
  const texto = readFileSync(caminho, "utf8");
  let feitas = 0;
  const depois = texto.split(de).reduce((acc, parte, i) => {
    if (i === 0) return parte;
    const trocar = quantas === 0 || feitas < quantas;
    if (trocar) feitas++;
    return acc + (trocar ? para : de) + parte;
  }, "");
  if (feitas === 0) throw new Falha(`${arquivo}: não achei "${de}" para trocar`, "git checkout -- .");
  if (exato !== null && feitas !== exato) throw new Falha(`${arquivo}: troquei ${feitas} ocorrência(s) de "${de}", esperava ${exato}`, "git checkout -- .");
  writeFileSync(caminho, depois);
}

/** Troca a versão antiga pela nova em todos os ARQUIVOS_DA_VERSAO de `raiz` (o repositório, ou uma cópia nos testes). */
export function trocarVersaoNosArquivos(antiga, nova, raiz = RAIZ) {
  trocarNoArquivo(raiz, "mcp/mcpb/manifest.json", `"version": "${antiga}"`, `"version": "${nova}"`, { exato: 1 });
  trocarNoArquivo(raiz, "mcp/package.json", `"version": "${antiga}"`, `"version": "${nova}"`, { exato: 1 });
  trocarNoArquivo(raiz, "mcp/package-lock.json", `"version": "${antiga}"`, `"version": "${nova}"`, { quantas: 2, exato: 2 });
  trocarNoArquivo(raiz, "mcp/src/versao.ts", `"${antiga}"`, `"${nova}"`, { exato: 1 });
  trocarNoArquivo(raiz, "mcp/test/manifest.test.ts", `manifesto.version, "${antiga}"`, `manifesto.version, "${nova}"`, { exato: 1 });
  trocarNoArquivo(raiz, "webhook-fila/package.json", `"version": "${antiga}"`, `"version": "${nova}"`, { exato: 1 });
  trocarNoArquivo(raiz, "webhook-fila/package-lock.json", `"version": "${antiga}"`, `"version": "${nova}"`, { quantas: 2, exato: 2 });
  trocarNoArquivo(raiz, "webhook-fila/src/versao.ts", `"${antiga}"`, `"${nova}"`, { exato: 1 });
}

function passo(texto) {
  console.log(`\n==> ${texto}`);
}

function preparar(versao) {
  exigirVersaoNova(versao);
  passo("Conferindo o ponto de partida");
  exigirMainLimpaEAtualizada({ exigirArvoreLimpa: true });
  const atual = versaoDoPacote(RAIZ);
  if (!atual || !ehSemver(atual)) throw new Falha("mcp/package.json sem versão X.Y.Z válida");
  if (compararVersoes(versao, atual) <= 0) throw new Falha(`${versao} não é maior que a versão atual (${atual})`);
  exigirTagLivre(versao);
  console.log(`  ${atual} -> ${versao}, main limpa e igual a origin/main, tag v${versao} livre`);

  const desfazer = `git checkout -- .   (os quatro arquivos da release são ignorados pelo git; pode apagar ${ARQUIVOS_DA_RELEASE.join(", ")})`;
  try {
    passo(`Trocando a versão em ${ARQUIVOS_DA_VERSAO.length} arquivos`);
    trocarVersaoNosArquivos(atual, versao);

    passo("npm run check");
    externo("npm", ["run", "check"], { cwd: MCP, herdar: true });

    passo("npm run pacote-da-release (único empacotamento: .mcpb, .sha256, .skill, zip do plugin e marketplace.json)");
    externo("npm", ["run", "pacote-da-release"], { cwd: MCP, herdar: true });
    for (const arquivo of ARQUIVOS_DA_RELEASE) if (!existsSync(join(RAIZ, arquivo))) throw new Falha(`${arquivo} não foi gerado`);
    const hash = sha256Arquivo(join(RAIZ, ARQUIVOS_DA_RELEASE[0]));
    const hashDoPlugin = sha256Arquivo(join(RAIZ, CAMINHO_PLUGIN_ZIP));

    passo("Conferência de lançamento (com o pacote)");
    const problemas = conferirArvore(RAIZ, { exigirPacote: true });
    if (problemas.length) throw new Falha(`a conferência achou ${problemas.length} problema(s):\n${problemas.map((p) => `  - ${p}`).join("\n")}`);
    console.log("  tudo certo");

    passo("Resultado");
    console.log(git("diff", "--stat"));
    console.log(`\nSHA-256 do pacote: ${hash}`);
    console.log(`SHA-256 do plugin (no ${CAMINHO_MARKETPLACE}): ${hashDoPlugin}`);
    console.log(`\nPróximo passo: revise o diff (git diff) e, estando de acordo, rode:\n  npm run lancar -- publicar ${versao} --notas "o que mudou"\n(Nada foi commitado.)`);
  } catch (erro) {
    if (erro instanceof Falha && !erro.desfazer) erro.desfazer = desfazer;
    throw erro;
  }
}

// ---------------------------------------------------------------------------------------------
// Fase 2: publicar

function exigirEstadoDoPreparar(versao) {
  const atual = versaoDoPacote(RAIZ);
  if (atual !== versao) throw new Falha(`os arquivos estão na versão ${atual}, esperava ${versao}. Rode preparar ${versao} antes.`);
  const noCommit = JSON.parse(git("show", "HEAD:mcp/package.json")).version;
  if (compararVersoes(versao, noCommit) <= 0) throw new Falha(`${versao} não é maior que a versão do último commit (${noCommit})`);

  const linhas = statusPorcelain();
  const modificados = new Set();
  const estranhos = [];
  for (const linha of linhas) {
    const caminho = linha.slice(3);
    const estado = linha.slice(0, 2).trim();
    // O marketplace.json pode estar novo (a primeira versão com plugin) ou modificado.
    if ((estado === "M" || (estado === "??" && caminho === CAMINHO_MARKETPLACE)) && ARQUIVOS_DO_PREPARAR.includes(caminho)) modificados.add(caminho);
    else if (estado === "??" && caminho === ".claude-plugin/") modificados.add(CAMINHO_MARKETPLACE);
    else estranhos.push(linha);
  }
  if (estranhos.length) throw new Falha(`há mudanças fora do que o preparar deixa:\n${estranhos.map((l) => `  ${l}`).join("\n")}`);
  const faltando = ARQUIVOS_DO_PREPARAR.filter((a) => !modificados.has(a));
  if (faltando.length) throw new Falha(`o preparar deixaria modificados também: ${faltando.join(", ")}`);
  const ausentes = ARQUIVOS_DA_RELEASE.filter((a) => !existsSync(join(RAIZ, a)));
  if (ausentes.length) throw new Falha(`faltam ${ausentes.join(", ")}. Rode preparar ${versao} (publicar não empacota).`);
}

function repoDoGitHub() {
  try {
    const url = git("remote", "get-url", "origin");
    return url.match(/github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/)?.[1] ?? REPO_PADRAO;
  } catch {
    return REPO_PADRAO;
  }
}

const esperar = (ms) => new Promise((pronto) => setTimeout(pronto, ms));

/**
 * Roda um `gh` de leitura. O repositório é público, mas a conferência passa pelo `gh` (é o que sabe baixar o tarball
 * da tag e os anexos). Sem login, a conferência falha dizendo o que fazer (em vez de acusar defeito).
 */
function gh(...args) {
  try {
    return externo("gh", args);
  } catch (erro) {
    if (/gh auth login|not logged in|authentication|HTTP 401|GH_TOKEN/i.test(erro.message)) {
      throw new Falha(`o gh não está logado: rode "gh auth login" e confira de novo.\n${erro.message}`);
    }
    throw erro;
  }
}

/** Tenta de novo por um tempo: logo depois da release, o GitHub pode demorar a servir os anexos. */
async function comTentativas(descricao, tentativas, intervaloMs, acao) {
  let ultimo;
  for (let i = 1; i <= tentativas; i++) {
    try {
      return acao();
    } catch (erro) {
      if (!(erro instanceof Falha) || /gh auth login/.test(erro.message)) throw erro;
      ultimo = erro;
      if (i < tentativas) await esperar(intervaloMs);
    }
  }
  throw new Falha(`${descricao}: ${ultimo.message}`);
}

/** Espera a ÚLTIMA release do GitHub ser a tag (até 5 minutos, a cada 10 s). Devolve a última vista. */
async function esperarUltimaSer(repo, tag) {
  let ultima = "";
  for (let tentativa = 1; tentativa <= 30; tentativa++) {
    ultima = gh("release", "view", "--repo", repo, "--json", "tagName", "--jq", ".tagName");
    if (ultima === tag) return ultima;
    if (tentativa === 1) console.log(`  a última release é ${ultima}; esperando ${tag} virar a última...`);
    await esperar(10000);
  }
  return ultima;
}

/**
 * Confere o que foi publicado, pelo `gh`. (a) O tarball da tag: as regras de texto, versão e skill valem nele.
 * (b) Os quatro arquivos da última release, que é o que o instalador baixa: a última release tem de ser esta tag, o
 * .mcpb tem de bater com o .sha256, o .skill tem de ser igual à skill/ do tarball e o zip do plugin tem de bater com
 * o marketplace.json do tarball (SHA-256, versão e conteúdo). (c) O marketplace.json do main é o da tag: é ele que o
 * Claude Code do aluno lê para saber da versão nova. Devolve os problemas.
 */
async function conferirPublicado(versao) {
  const repo = repoDoGitHub();
  const tag = `v${versao}`;
  const pasta = mkdtempSync(join(tmpdir(), "lancamento-publicado-"));
  try {
    const baixados = join(pasta, "baixados");
    const extraido = join(pasta, "fonte");
    mkdirSync(baixados);
    mkdirSync(extraido);
    await comTentativas(`não consegui baixar o tarball da tag ${tag}`, 6, 5000, () =>
      gh("release", "download", tag, "--repo", repo, "--archive", "tar.gz", "--dir", baixados),
    );
    const tarballs = readdirSync(baixados).filter((n) => n.endsWith(".tar.gz"));
    if (tarballs.length !== 1) return [`esperava um tarball da tag ${tag}, achei ${tarballs.length}`];
    const tarball = join(baixados, tarballs[0]);
    // O nome da pasta de dentro vem do próprio tarball: a primeira entrada.
    const primeira = externo("tar", ["-tzf", tarball], { aparar: false }).split("\n")[0] ?? "";
    const pastaDoTarball = primeira.split("/")[0];
    if (!pastaDoTarball) return [`o tarball da tag ${tag} está vazio`];
    externo("tar", ["-xzf", tarball, "-C", extraido]);
    const raizExtraida = join(extraido, pastaDoTarball);
    if (!existsSync(raizExtraida)) return [`o tarball da tag ${tag} não tem a pasta ${pastaDoTarball}`];

    console.log(`  (a) tarball da tag ${tag}: regras de texto, versão e skill`);
    const problemas = conferirArvore(raizExtraida, { exigirPacote: false }).map((p) => `tarball da tag: ${p}`);

    const ultima = await esperarUltimaSer(repo, tag);
    console.log(`  (b) última release do GitHub: ${ultima}`);
    if (ultima !== tag) {
      problemas.push(`a última release do GitHub é ${ultima} depois de 5 minutos, esperava ${tag} (o instalador baixa da última). Confira de novo com: npm run lancar -- conferir-publicado ${versao}`);
      return problemas;
    }

    // Os quatro arquivos, da última release (sem tag), que é o que o INSTALL baixa.
    mkdirSync(join(raizExtraida, "mcp"), { recursive: true });
    for (const arquivo of ARQUIVOS_DA_RELEASE) {
      const nome = arquivo.split("/").pop();
      await comTentativas(`não consegui baixar ${nome} da última release`, 6, 5000, () =>
        gh("release", "download", "--repo", repo, "--pattern", nome, "--dir", join(raizExtraida, "mcp"), "--clobber"),
      );
    }
    const hashBaixado = sha256Arquivo(join(raizExtraida, ARQUIVOS_DA_RELEASE[0]));
    console.log(`  SHA-256 do ${NOME_PACOTE} baixado da última release: ${hashBaixado}`);
    console.log(`  ${NOME_SHA256} baixado: ${readFileSync(join(raizExtraida, ARQUIVOS_DA_RELEASE[1]), "utf8").trim()}`);
    console.log(`  (b) ${NOME_SKILL_ZIP} comparado com a skill/ do tarball; ${NOME_PLUGIN_ZIP} comparado com o ${CAMINHO_MARKETPLACE} do tarball`);
    problemas.push(...conferirArvore(raizExtraida, { exigirPacote: true }).filter((p) => !problemas.includes(`tarball da tag: ${p}`)).map((p) => `release baixada: ${p}`));
    problemas.push(...(await conferirMarketplaceDoMain(repo, versao, sha256Arquivo(join(raizExtraida, CAMINHO_PLUGIN_ZIP)))));
    return problemas;
  } finally {
    rmSync(pasta, { recursive: true, force: true });
  }
}

/**
 * (c) O marketplace.json do main no GitHub: aponta para o zip desta versão, com a versão desta release e o SHA-256 do zip
 * baixado da release. O GitHub pode demorar uns segundos a servir o main novo.
 */
async function conferirMarketplaceDoMain(repo, versao, hashDoZip) {
  console.log(`  (c) ${CAMINHO_MARKETPLACE} do main`);
  let mkt;
  try {
    const texto = await comTentativas(`não consegui ler o ${CAMINHO_MARKETPLACE} do main`, 6, 5000, () =>
      gh("api", "-H", "Accept: application/vnd.github.raw", `repos/${repo}/contents/${CAMINHO_MARKETPLACE}?ref=main`),
    );
    mkt = JSON.parse(texto);
  } catch (erro) {
    return [`main: ${erro.message}`];
  }
  return problemasDoMarketplaceDoMain(mkt, versao, hashDoZip);
}

/** Compara o marketplace.json do main com a versão publicada e o SHA-256 do zip baixado. */
export function problemasDoMarketplaceDoMain(mkt, versao, hashDoZip) {
  const entrada = mkt?.plugins?.[0];
  const problemas = [];
  if (entrada?.version !== versao) problemas.push(`main: ${CAMINHO_MARKETPLACE} com version ${JSON.stringify(entrada?.version)}, esperava ${versao} (o aluno não recebe a atualização)`);
  if (entrada?.source?.url !== urlDoPluginZip(versao)) problemas.push(`main: ${CAMINHO_MARKETPLACE} com url ${JSON.stringify(entrada?.source?.url)}, esperava ${urlDoPluginZip(versao)}`);
  if (entrada?.source?.sha256 !== hashDoZip) problemas.push(`main: ${CAMINHO_MARKETPLACE} com sha256 ${JSON.stringify(entrada?.source?.sha256)}, esperava ${hashDoZip} (o do ${NOME_PLUGIN_ZIP} baixado da release)`);
  return problemas;
}

/**
 * Põe a versão nova no topo do CHANGELOG.md da raiz (logo antes da primeira "## v"), com a data de hoje e as mesmas notas da
 * release. Assim o changelog do repositório nunca fica para trás das releases do GitHub.
 */
export function acrescentarAoChangelog(caminho, tag, notas, hoje = new Date()) {
  const data = `${hoje.getFullYear()}-${String(hoje.getMonth() + 1).padStart(2, "0")}-${String(hoje.getDate()).padStart(2, "0")}`;
  const entrada = `## ${tag} (${data})\n\n${notas.trim()}\n\n`;
  const atual = existsSync(caminho) ? readFileSync(caminho, "utf8") : "# Changelog\n\n";
  if (atual.includes(`## ${tag} (`)) throw new Falha(`o CHANGELOG.md já tem ${tag}. Nada foi commitado nem publicado.`);
  const i = atual.indexOf("\n## v");
  const novo = i === -1 ? `${atual.trimEnd()}\n\n${entrada}` : `${atual.slice(0, i + 1)}${entrada}${atual.slice(i + 1)}`;
  writeFileSync(caminho, novo);
}

/**
 * A ordem do envio, com o "como desfazer" de depois de cada passo. A tag sobe antes do main e a release sai entre os
 * dois: o marketplace.json do main só aponta para o zip da versão nova quando a release com o zip já existe.
 */
export function passosDoEnvio(tag, notas, mensagem, raiz = RAIZ) {
  return [
    { comando: "git", args: ["add", ...ARQUIVOS_DO_COMMIT], desfazerDepois: `git reset   (nada foi commitado; o CHANGELOG.md já tem ${tag})` },
    { comando: "git", args: ["commit", "-m", mensagem], desfazerDepois: "git reset --soft HEAD~1   (o commit ainda não foi enviado)" },
    { comando: "git", args: ["tag", "-a", tag, "-m", tag], desfazerDepois: `git tag -d ${tag} && git reset --soft HEAD~1   (nada foi enviado ainda)` },
    {
      comando: "git",
      args: ["push", "origin", tag],
      desfazerDepois: `a tag ${tag} JÁ ESTÁ no remoto e não se move; o main ainda não foi enviado. Crie a release com gh release create ${tag} ${ARQUIVOS_DA_RELEASE.join(" ")} --verify-tag e depois git push origin main (ou corrija com uma versão nova)`,
    },
    {
      comando: "gh",
      args: ["release", "create", tag, ...ARQUIVOS_DA_RELEASE.map((a) => join(raiz, a)), "--title", tag, "--notes", notas, "--verify-tag"],
      desfazerDepois: `a release ${tag} JÁ ESTÁ publicada; falta só git push origin main (até lá o marketplace do main aponta para a versão anterior)`,
    },
    { comando: "git", args: ["push", "origin", "main"], desfazerDepois: `o commit, a tag e a release ${tag} JÁ ESTÃO no remoto; a tag não se move: corrija com uma versão nova` },
  ];
}

async function publicar(versao, notas) {
  exigirVersaoNova(versao);
  if (!notas || !notas.trim()) throw new Falha('--notas é obrigatório: npm run lancar -- publicar X.Y.Z --notas "o que mudou"');
  const tag = `v${versao}`;
  if (simular) console.log("MODO SIMULAR: as checagens rodam de verdade; comandos que escrevem só são impressos.");

  passo("Conferindo que a árvore está como o preparar deixou");
  exigirMainLimpaEAtualizada({ exigirArvoreLimpa: false });
  exigirEstadoDoPreparar(versao);
  exigirTagLivre(versao);
  console.log(`  versão ${versao} nos arquivos, só os ${ARQUIVOS_DO_PREPARAR.length} arquivos esperados modificados, os quatro arquivos da release presentes`);

  passo("Conferência de lançamento (com o pacote, sem empacotar de novo)");
  const problemas = conferirArvore(RAIZ, { exigirPacote: true });
  if (problemas.length) throw new Falha(`a conferência achou ${problemas.length} problema(s):\n${problemas.map((p) => `  - ${p}`).join("\n")}\nNada foi commitado nem publicado.`);
  console.log("  tudo certo");

  const primeiraLinha = notas.trim().split("\n")[0];
  const mensagem = `${tag}: ${primeiraLinha}`;
  let desfazer = "nada foi alterado";
  try {
    passo("Changelog");
    const changelog = join(RAIZ, "CHANGELOG.md");
    if (simular) console.log(`  (simular) acrescentaria "## ${tag}" no topo do CHANGELOG.md`);
    else {
      acrescentarAoChangelog(changelog, tag, notas);
      console.log(`  ${tag} no topo do CHANGELOG.md`);
      desfazer = "git checkout -- CHANGELOG.md   (só o changelog mudou)";
    }
    passo("Commit, tag, envio da tag, release e envio do main");
    for (const passoDoEnvio of passosDoEnvio(tag, notas, mensagem)) {
      externo(passoDoEnvio.comando, passoDoEnvio.args, { escreve: true });
      desfazer = passoDoEnvio.desfazerDepois;
    }
  } catch (erro) {
    if (erro instanceof Falha) erro.desfazer = desfazer;
    throw erro;
  }

  if (simular) {
    console.log("\nSimulação terminada: nenhum comando que escreve foi rodado.");
    console.log(`Depois do release, a fase real baixaria, pelo gh, o tarball da tag ${tag} e os quatro arquivos da última release, confirmaria que a última release é ${tag}, leria o ${CAMINHO_MARKETPLACE} do main e conferiria tudo.`);
    return;
  }

  await relatarPublicado(versao);
}

/** Roda a conferência do que está no GitHub e diz o resultado. Também é a fase `conferir-publicado`. */
async function relatarPublicado(versao) {
  const tag = `v${versao}`;
  passo("Conferindo pelo que foi publicado");
  const publicados = await conferirPublicado(versao);
  if (publicados.length) {
    console.error(`\nA VERSÃO PUBLICADA ${tag} ESTÁ COM DEFEITO:`);
    for (const p of publicados) console.error(`  - ${p}`);
    console.error("A tag não se move e o instalador baixa da última release: corrija e lance uma versão nova.");
    process.exitCode = 1;
    return;
  }
  console.log(`\n${tag} publicada e conferida pelo que está no GitHub: tudo certo.`);
}

// ---------------------------------------------------------------------------------------------

function lerArgumentos(argv) {
  const [fase, versao, ...resto] = argv;
  const opcoes = { fase, versao, notas: null, simular: false };
  for (let i = 0; i < resto.length; i++) {
    if (resto[i] === "--simular") opcoes.simular = true;
    else if (resto[i] === "--notas") {
      if (resto[i + 1] === undefined) throw new Falha("--notas precisa de um texto");
      opcoes.notas = resto[++i];
    } else throw new Falha(`opção desconhecida: ${resto[i]}`);
  }
  return opcoes;
}

async function main() {
  const uso = 'Uso:\n  npm run lancar -- preparar X.Y.Z\n  npm run lancar -- publicar X.Y.Z --notas "texto" [--simular]\n  npm run lancar -- conferir-publicado X.Y.Z';
  try {
    const opcoes = lerArgumentos(process.argv.slice(2));
    if (opcoes.fase === "preparar" && opcoes.versao) {
      if (opcoes.simular || opcoes.notas) throw new Falha("--simular e --notas são da fase publicar");
      preparar(opcoes.versao);
    } else if (opcoes.fase === "publicar" && opcoes.versao) {
      simular = opcoes.simular;
      await publicar(opcoes.versao, opcoes.notas);
    } else if (opcoes.fase === "conferir-publicado" && opcoes.versao) {
      if (opcoes.simular || opcoes.notas) throw new Falha("--simular e --notas são da fase publicar");
      await relatarPublicado(opcoes.versao);
    } else {
      console.error(uso);
      process.exit(2);
    }
  } catch (erro) {
    if (!(erro instanceof Falha)) throw erro;
    console.error(`\nFALHOU: ${erro.message}`);
    if (erro.desfazer) console.error(`Para desfazer: ${erro.desfazer}`);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
