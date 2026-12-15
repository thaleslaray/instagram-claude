// Monta a árvore completa do repositório PÚBLICO do plugin (marketplace `instagram-claude`) a partir do build atual
// e da pasta skill/. O repositório público só leva o plugin pronto: o servidor compilado (um arquivo) e a skill.
// Nenhum código-fonte, nenhum segredo. Quem publica copia a pasta de saída para o repositório público.
//
// Rodar: npm run plugin [-- --saida <pasta>]     (roda o build antes; padrão: mcp/plugin-dist/, ignorada pelo git)

import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { arquivosDaSkill, NOME_DA_SKILL } from "./lancamento/conferencia.mjs";

export const NOME_DO_MARKETPLACE = "instagram-claude";
export const NOME_DO_PLUGIN = "instagram";
export const REPOSITORIO_PUBLICO = "thaleslaray/instagram-claude-plugin";
export const PASTA_DO_PLUGIN = `plugins/${NOME_DO_PLUGIN}`;
const AUTOR = { name: "Thales Laray", url: "https://thaleslaray.com.br" };
const DESCRICAO = "O Claude lê e opera o seu Instagram profissional pela API oficial da Meta: DMs, comentários, posts e números. Nada é publicado, respondido ou apagado sem o seu sim.";

const RAIZ_DO_REPO = resolve(join(dirname(fileURLToPath(import.meta.url)), "../.."));

const json = (objeto) => `${JSON.stringify(objeto, null, 2)}\n`;

export function marketplaceJson() {
  return {
    name: NOME_DO_MARKETPLACE,
    owner: { name: AUTOR.name, url: AUTOR.url },
    metadata: { description: "Plugin do Instagram para o Claude Code (aba Code do Claude Desktop e terminal)." },
    plugins: [{ name: NOME_DO_PLUGIN, source: `./${PASTA_DO_PLUGIN}`, description: DESCRICAO, category: "social" }],
  };
}

export function pluginJson(versao, comLicenca) {
  return {
    name: NOME_DO_PLUGIN,
    version: versao,
    description: DESCRICAO,
    author: AUTOR,
    homepage: `https://github.com/${REPOSITORIO_PUBLICO}`,
    repository: `https://github.com/${REPOSITORIO_PUBLICO}`,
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
    },
  };
}

/** O token NÃO entra aqui: fica no cofre do computador (extensão do Desktop ou página de contas). */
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
        },
      },
    },
  };
}

export function readmeDoPlugin() {
  return `# Instagram para o Claude Code

Plugin do Instagram: o Claude lê e opera a sua conta profissional pela API oficial da Meta (DMs, comentários, posts, números). Publicar, responder e apagar só acontecem depois do seu sim, num formulário na aba Code.

## Instalar

Na aba Code do Claude Desktop (ou no Claude Code do terminal), um comando de cada vez:

\`\`\`
/plugin marketplace add ${REPOSITORIO_PUBLICO}
/plugin install ${NOME_DO_PLUGIN}@${NOME_DO_MARKETPLACE}
\`\`\`

Depois abra uma sessão nova. Ligue a atualização automática: \`/plugin\`, aba Marketplaces, \`${NOME_DO_MARKETPLACE}\`, atualização automática.

## Já tinha a cópia manual?

Se você ligou o conector com \`claude mcp add-json\`, tire essa cópia antes (as duas juntas confundem o Claude):

\`\`\`
claude mcp remove instagram -s user
\`\`\`

## O token

O token do Instagram não vai nas opções do plugin: ele fica no cofre do computador (Keychain no Mac, arquivo cifrado no Windows). Cole-o no campo da extensão Instagram do Claude Desktop, que continua valendo para a conversa comum, ou peça ao Claude "quero adicionar uma conta do Instagram" para abrir a página de contas.

Sem a skill \`instagram-app-meta\`? Ela vem junto com o plugin: na aba Code, digite \`/instagram:instagram-app-meta\` e ela leva você do zero até o token.
`;
}

/** Monta a árvore em \`saida\`. Devolve a lista de arquivos (caminhos relativos). */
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
    if (!vazia && !existsSync(join(saida, ".claude-plugin", "marketplace.json"))) {
      throw new Error(`${saida} já existe e não é uma saída anterior deste script; apague ou escolha outra pasta`);
    }
    rmSync(saida, { recursive: true, force: true });
  }

  const licenca = join(raiz, "LICENSE");
  const temLicenca = existsSync(licenca);
  const comLicencaMit = temLicenca && /^MIT License/.test(readFileSync(licenca, "utf8"));
  const pasta = join(saida, PASTA_DO_PLUGIN);
  const grava = (caminho, texto) => {
    mkdirSync(dirname(join(saida, caminho)), { recursive: true });
    writeFileSync(join(saida, caminho), texto);
  };

  grava(".claude-plugin/marketplace.json", json(marketplaceJson()));
  grava(`${PASTA_DO_PLUGIN}/.claude-plugin/plugin.json`, json(pluginJson(versao, comLicencaMit)));
  grava(`${PASTA_DO_PLUGIN}/.mcp.json`, json(mcpJson()));
  grava("README.md", readmeDoPlugin());
  mkdirSync(join(pasta, "server"), { recursive: true });
  cpSync(servidor, join(pasta, "server", "index.mjs"));
  for (const arq of arquivosDaSkillAqui) {
    const para = join(pasta, "skills", NOME_DA_SKILL, arq);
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
