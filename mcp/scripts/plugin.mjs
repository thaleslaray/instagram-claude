// Monta o plugin `instagram` do Claude Code a partir do build atual e da pasta skill/: a raiz do plugin (o que vai no
// instagram-plugin.zip da release) e o marketplace.json da raiz do repositório, que aponta para esse zip.
// O repositório thaleslaray/instagram-claude é o próprio marketplace (`instagram-claude`): o plugin chega por release,
// com fonte "archive" (o zip anexado à release, com o SHA-256 fixado) e a `version` na entrada do marketplace.
//
// Rodar: npm run plugin [-- --saida <pasta>]     (roda o build antes; só monta a pasta, padrão mcp/plugin-dist/, ignorada pelo git)
// O zip e o marketplace.json saem do npm run pacote-da-release (scripts/lancamento/pacote.mjs).

import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { arquivosDaSkill, NOME_DA_SKILL, NOME_DO_MARKETPLACE, NOME_DO_PLUGIN, REPOSITORIO, urlDoPluginZip } from "./lancamento/conferencia.mjs";

export { NOME_DO_MARKETPLACE, NOME_DO_PLUGIN, REPOSITORIO, urlDoPluginZip };
const AUTOR = { name: "Thales Laray", url: "https://thaleslaray.com.br" };
const DESCRICAO = "O Claude lê e opera o seu Instagram profissional pela API oficial da Meta: DMs, comentários, posts e números. Nada é publicado, respondido ou apagado sem o seu sim.";

const RAIZ_DO_REPO = resolve(join(dirname(fileURLToPath(import.meta.url)), "../.."));

const json = (objeto) => `${JSON.stringify(objeto, null, 2)}\n`;

/** O marketplace.json da raiz: a versão mora AQUI (não no plugin.json), e o SHA-256 fixa o zip baixado. */
export function marketplaceJson(versao, sha256) {
  return {
    name: NOME_DO_MARKETPLACE,
    owner: { name: AUTOR.name, url: AUTOR.url },
    metadata: { description: "Plugin do Instagram para o Claude Code (aba Code do Claude Desktop e terminal)." },
    plugins: [
      {
        name: NOME_DO_PLUGIN,
        source: { source: "archive", url: urlDoPluginZip(versao), sha256 },
        version: versao,
        description: DESCRICAO,
        category: "social",
      },
    ],
  };
}

/** Sem `version`: ela fica só na entrada do marketplace (a doc manda não declarar nos dois lugares). */
export function pluginJson(comLicenca) {
  return {
    name: NOME_DO_PLUGIN,
    description: DESCRICAO,
    author: AUTOR,
    homepage: `https://github.com/${REPOSITORIO}`,
    repository: `https://github.com/${REPOSITORIO}`,
    ...(comLicenca ? { license: "MIT" } : {}),
    keywords: ["instagram", "dm", "comentarios", "publicacao", "insights"],
    userConfig: {
      uploadcare_public_key: {
        type: "string",
        title: "Opcional: chave pública do Uploadcare",
        description: "Deixe em branco se não usa. Só serve para publicar foto que está no seu computador (vídeo e mídia de DM não precisam). Não é segredo.",
        required: false,
      },
      webhook_url: {
        type: "string",
        title: "Opcional: endereço do webhook com fila (https)",
        description: "Deixe em branco se não usa. O endereço https do seu Worker (como https://instagram-webhook-minimo.seu-nome.workers.dev). Não é segredo.",
        required: false,
      },
      // 0.12.1: os dois segredos do Worker (etapa 11e). Sem extensão, era o único jeito de entregá-los ao plugin. Ficam no cofre
      // do Claude Code (sensitive); em branco, o conector lê o que a extensão guardou no cofre do computador.
      webhook_token: {
        type: "string",
        title: "Opcional: token do webhook (RELAY_TOKEN)",
        description: "Deixe em branco se não usa o Worker. O RELAY_TOKEN que você gerou na etapa 11e da skill.",
        required: false,
        sensitive: true,
      },
      webhook_admin_secret: {
        type: "string",
        title: "Opcional: senha de administração do webhook (ADMIN_SECRET)",
        description: "Deixe em branco se não usa o Worker. O ADMIN_SECRET que você gerou na etapa 11e da skill.",
        required: false,
        sensitive: true,
      },
    },
  };
}

/** O token do Instagram NÃO entra aqui: fica no cofre do computador (página de contas ou extensão do Desktop). */
export function mcpJson() {
  return {
    mcpServers: {
      [NOME_DO_PLUGIN]: {
        command: "node",
        args: ["${CLAUDE_PLUGIN_ROOT}/server/index.mjs"],
        env: {
          IG_INSTALACAO: "plugin",
          IG_UPLOADCARE_PUBLIC_KEY: "${user_config.uploadcare_public_key}",
          IG_WEBHOOK_URL: "${user_config.webhook_url}",
          IG_WEBHOOK_TOKEN: "${user_config.webhook_token}",
          IG_WEBHOOK_ADMIN_SECRET: "${user_config.webhook_admin_secret}",
        },
      },
    },
  };
}

export function readmeDoPlugin() {
  return `# Instagram para o Claude Code

Plugin do Instagram: o Claude lê e opera a sua conta profissional pela API oficial da Meta (DMs, comentários, posts, números). Publicar, responder e apagar só acontecem depois do seu sim, num formulário na aba Code.

Precisa do Node 22 ou mais novo no computador (\`node --version\`).

## Instalar

Na aba Code do Claude Desktop (ou no Claude Code do terminal), um comando de cada vez:

\`\`\`
/plugin marketplace add ${REPOSITORIO}
/plugin install ${NOME_DO_PLUGIN}@${NOME_DO_MARKETPLACE}
\`\`\`

Ligue a atualização automática: \`/plugin\`, aba Marketplaces, \`${NOME_DO_MARKETPLACE}\`. Depois \`/reload-plugins\` (ou uma sessão nova) e \`/${NOME_DO_PLUGIN}:${NOME_DA_SKILL}\`: a skill leva você do zero até o token.

## O token

O token do Instagram não vai nas opções do plugin: ele fica no cofre do computador (Keychain no Mac, arquivo cifrado no Windows). Peça ao Claude "quero adicionar uma conta do Instagram": ele abre a página de contas, onde você cola o token. Nunca no chat.

## As opções

Em \`/plugin\`, aba Installed, \`${NOME_DO_PLUGIN}\`, Configure: a chave pública do Uploadcare (etapa 10 da skill) e o endereço, o token e a senha de administração do Worker (etapa 11e). Todas opcionais.

## Já tinha a versão antiga?

Tire a cópia manual (\`claude mcp remove instagram -s user\`) e a skill avulsa (\`~/.claude/skills/instagram-app-meta\`): o plugin traz as duas.

Guia completo: https://github.com/${REPOSITORIO}
`;
}

/**
 * Monta a raiz do plugin em `saida` (o que vai no topo do zip): .claude-plugin/plugin.json, .mcp.json, server/index.mjs,
 * skills/instagram-app-meta/, README.md e LICENSE. Devolve a versão do conector e a lista de arquivos (caminhos relativos).
 */
export function montarPlugin({ raiz = RAIZ_DO_REPO, saida = join(raiz, "mcp", "plugin-dist") } = {}) {
  const servidor = join(raiz, "mcp", "mcpb", "server", "index.mjs");
  if (!existsSync(servidor)) throw new Error("mcp/mcpb/server/index.mjs não existe; rode npm run build antes");
  const versao = JSON.parse(readFileSync(join(raiz, "mcp", "package.json"), "utf8")).version;
  if (!/^\d+\.\d+\.\d+$/.test(versao)) throw new Error(`versão do conector inválida: ${versao}`);
  const origemDaSkill = join(raiz, "skill");
  const arquivosDaSkillAqui = arquivosDaSkill(origemDaSkill);
  if (!arquivosDaSkillAqui.includes("SKILL.md")) throw new Error("skill/SKILL.md não existe");

  // Só apaga uma saída que já foi gerada por este script (ou que está vazia): nunca uma pasta qualquer.
  if (existsSync(saida)) {
    const vazia = readdirSync(saida).length === 0;
    if (!vazia && !existsSync(join(saida, ".claude-plugin", "plugin.json"))) {
      throw new Error(`${saida} já existe e não é uma saída anterior deste script; apague ou escolha outra pasta`);
    }
    rmSync(saida, { recursive: true, force: true });
  }

  const licenca = join(raiz, "LICENSE");
  const temLicenca = existsSync(licenca);
  const comLicencaMit = temLicenca && /^MIT License/.test(readFileSync(licenca, "utf8"));
  const grava = (caminho, texto) => {
    mkdirSync(dirname(join(saida, caminho)), { recursive: true });
    writeFileSync(join(saida, caminho), texto);
  };

  grava(".claude-plugin/plugin.json", json(pluginJson(comLicencaMit)));
  grava(".mcp.json", json(mcpJson()));
  grava("README.md", readmeDoPlugin());
  mkdirSync(join(saida, "server"), { recursive: true });
  cpSync(servidor, join(saida, "server", "index.mjs"));
  for (const arq of arquivosDaSkillAqui) {
    const para = join(saida, "skills", NOME_DA_SKILL, arq);
    mkdirSync(dirname(para), { recursive: true });
    cpSync(join(origemDaSkill, arq), para);
  }
  if (temLicenca) cpSync(licenca, join(saida, "LICENSE"));

  const lista = [];
  const andar = (dir) => {
    for (const nome of readdirSync(dir, { withFileTypes: true })) {
      const completo = join(dir, nome.name);
      if (nome.isDirectory()) andar(completo);
      else lista.push(completo.slice(saida.length + 1));
    }
  };
  andar(saida);
  return { versao, arquivos: lista.sort() };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  let saida;
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--saida" && argv[i + 1]) saida = resolve(argv[++i]);
    else {
      console.error("Uso: npm run plugin [-- --saida <pasta>]");
      process.exit(2);
    }
  }
  try {
    const { versao, arquivos } = montarPlugin(saida ? { saida } : {});
    console.log(`Plugin ${NOME_DO_PLUGIN} (versão ${versao}): ${arquivos.length} arquivos`);
    for (const a of arquivos) console.log(`  ${a}`);
  } catch (erro) {
    console.error(`Plugin: ${erro.message}`);
    process.exit(1);
  }
}
