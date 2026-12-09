// `npm run conferir`: leituras reais, SÓ DE LEITURA, em v27.0 e v26.0, com tabela no fim.
// Imprime contagens, nunca conteúdo de DM. Variáveis opcionais:
//   IG_CONFERIR_VERSOES=v27.0,v26.0   IG_CONFERIR_PERFIL_PUBLICO=bluebottle

import { escolherCofre, type Cofre } from "../src/cofre.ts";
import { escolherArmazemDeExtras, lerListaDeTokens } from "../src/tokens-extras.ts";
import { conferir, formatarTabela, PERFIL_PUBLICO_PADRAO, VERSOES_PADRAO } from "../src/conferencia.ts";
import { lerConfig } from "../src/config.ts";
import { descobrirContas } from "../src/contas.ts";

try {
  let config = lerConfig();
  let cofre: Cofre = escolherCofre(config);
  // 0.10.0: sem IG_ACCOUNT_ID, confere a primeira conta que o token alcança.
  if (config.contaId === "") {
    const lista = await lerListaDeTokens(cofre, escolherArmazemDeExtras(config));
    const achadas = await descobrirContas({ config, tokens: lista.tokens, doCampo: lista.doCampo });
    const primeira = achadas.contas[0];
    if (!primeira) throw new Error(achadas.tokens.map((t) => t.motivo).filter(Boolean).join("; ") || "Nenhuma conta do Instagram foi encontrada: guarde o token primeiro.");
    config = { ...config, contaId: primeira.id };
    cofre = primeira.cofre ?? cofre;
  }
  const versoes = (process.env.IG_CONFERIR_VERSOES ?? "").split(",").map((v) => v.trim()).filter(Boolean);
  const resultado = await conferir({
    config,
    cofre,
    versoes: versoes.length > 0 ? versoes : VERSOES_PADRAO,
    perfilPublico: process.env.IG_CONFERIR_PERFIL_PUBLICO?.trim() || PERFIL_PUBLICO_PADRAO,
  });
  console.log(formatarTabela(resultado));
  process.exitCode = resultado.ok ? 0 : 1;
} catch (erro) {
  console.log(`FALHA  configuração: ${erro instanceof Error ? erro.message : String(erro)}`);
  process.exitCode = 1;
}
