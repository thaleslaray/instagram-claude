// 0.10.0: o fuso da máquina, sempre. A Meta manda a hora em UTC; o dono vive no relógio dele. Nada de fuso fixo no código:
// tudo o que o dono lê (formulários, resultados) sai na hora local do computador, e as datas que ele digita (`desde`, `ate`) valem nela.

/** O fuso do computador (ex.: "America/Sao_Paulo"). Lido a cada uso: o `TZ` do processo é quem manda. */
export function fusoDaMaquina(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

type Partes = { ano: number; mes: number; dia: number; hora: number; minuto: number; segundo: number; semana: string };

const SEMANA = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];

/** A data e a hora de um instante no fuso da máquina. */
function partesLocais(ms: number): Partes {
  const f = new Intl.DateTimeFormat("en-US", { timeZone: fusoDaMaquina(), year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric", hourCycle: "h23" });
  const p: Record<string, string> = {};
  for (const parte of f.formatToParts(new Date(ms))) p[parte.type] = parte.value;
  const dia = Number(p.day);
  const ano = Number(p.year);
  const mes = Number(p.month);
  return { ano, mes, dia, hora: Number(p.hour) % 24, minuto: Number(p.minute), segundo: Number(p.second), semana: SEMANA[new Date(Date.UTC(ano, mes - 1, dia)).getUTCDay()]! };
}

const dois = (n: number): string => String(n).padStart(2, "0");

/** O instante (ms) ou o texto de data que a Meta manda (`2026-12-08T23:50:00+0000`); null se não for data. */
function paraMs(quando: number | string | Date): number | null {
  if (typeof quando === "number") return Number.isFinite(quando) ? quando : null;
  if (quando instanceof Date) return Number.isNaN(quando.getTime()) ? null : quando.getTime();
  const ms = Date.parse(quando.replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
  return Number.isNaN(ms) ? null : ms;
}

/** "08/12 20:50" na hora local; com o ano ("08/12/2025 20:50") só quando não é o ano de hoje. */
export function formatarLocal(quando: number | string | Date, agora: number = Date.now()): string {
  const ms = paraMs(quando);
  if (ms === null) return String(quando);
  const p = partesLocais(ms);
  const anoDeHoje = partesLocais(agora).ano;
  return `${dois(p.dia)}/${dois(p.mes)}${p.ano === anoDeHoje ? "" : `/${p.ano}`} ${dois(p.hora)}:${dois(p.minuto)}`;
}

/** "qui 11/12 às 19:00": o formato dos formulários de agendamento. */
export function formatarLonga(quando: number | string | Date): string {
  const ms = paraMs(quando);
  if (ms === null) return String(quando);
  const p = partesLocais(ms);
  return `${p.semana} ${dois(p.dia)}/${dois(p.mes)} às ${dois(p.hora)}:${dois(p.minuto)}`;
}

const NOMES_DE_CIDADE: Readonly<Record<string, string>> = { Sao_Paulo: "São Paulo", Cuiaba: "Cuiabá", Belem: "Belém", Maceio: "Maceió", Araguaina: "Araguaína", Santarem: "Santarém", Asuncion: "Assunção" };

/** O nome do fuso para o dono ler: "America/Sao_Paulo" vira "São Paulo". */
export function nomeDoFuso(fuso: string = fusoDaMaquina()): string {
  if (fuso === "UTC" || fuso === "Etc/UTC") return "UTC";
  const cidade = fuso.split("/").at(-1) ?? fuso;
  return NOMES_DE_CIDADE[cidade] ?? cidade.replaceAll("_", " ");
}

/** "qui 11/12 às 19:00 (São Paulo)": o horário dos formulários e das listas de agendamento, no fuso da máquina. */
export function formatarLongaComFuso(quando: number | string | Date): string {
  return `${formatarLonga(quando)} (${nomeDoFuso()})`;
}

/** Quanto o fuso da máquina está à frente do UTC naquele instante, em ms (negativo no Brasil). */
function deslocamento(ms: number): number {
  const p = partesLocais(ms);
  return Date.UTC(p.ano, p.mes - 1, p.dia, p.hora, p.minuto, p.segundo) - Math.floor(ms / 1000) * 1000;
}

/** O instante (ms) em que o relógio do computador marca a data e a hora dadas. */
export function instanteLocal(ano: number, mes: number, dia: number, hora = 0, minuto = 0, segundo = 0): number {
  const comoUtc = Date.UTC(ano, mes - 1, dia, hora, minuto, segundo);
  let ms = comoUtc - deslocamento(comoUtc);
  // Perto da troca do horário de verão o primeiro palpite pode errar a hora: um segundo passo acerta.
  ms = comoUtc - deslocamento(ms);
  return ms;
}

const DATA_ISO = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

/**
 * Lê uma data ISO que o dono (ou o Claude) escreveu. Sem hora, vale o dia no fuso da máquina (`fimDoDia` pega o último segundo dele);
 * com hora e sem fuso, vale a hora do relógio do computador; com fuso (`Z`, `-03:00`), vale o fuso dito. Devolve segundos Unix, ou
 * null se o texto não é uma data.
 */
export function lerDataLocal(texto: string, fimDoDia = false): number | null {
  const m = DATA_ISO.exec(texto.trim());
  if (!m) return null;
  const [, a, me, d, h, mi, s, fuso] = m;
  const ano = Number(a);
  const mes = Number(me);
  const dia = Number(d);
  if (mes < 1 || mes > 12 || dia < 1 || dia > 31) return null;
  if (h === undefined) {
    if (Number.isNaN(Date.UTC(ano, mes - 1, dia))) return null;
    return Math.floor(instanteLocal(ano, mes, dia) / 1000) + (fimDoDia ? 86_399 : 0);
  }
  if (fuso !== undefined) {
    const ms = Date.parse(texto.trim().replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));
    return Number.isNaN(ms) ? null : Math.floor(ms / 1000);
  }
  return Math.floor(instanteLocal(ano, mes, dia, Number(h), Number(mi), Number(s ?? 0)) / 1000);
}

// ---- os campos de hora dos resultados ----

/** Os campos dos resultados que levam uma hora ISO. Cada um ganha o `<campo>_local` ao lado. */
export const CAMPOS_DE_HORA: ReadonlySet<string> = new Set(["created_time", "updated_time", "timestamp", "quando", "ate", "desde", "fim", "ultima_da_pessoa", "responder_ate", "criada_em", "valido_ate", "iniciado_em", "atualizado_em", "gravado_em", "gerado_em", "publicado_em"]);

const ISO_COM_HORA = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/;

/** Este texto é uma hora ISO com fuso (o que a Meta e o servidor devolvem)? */
export const ehHoraIso = (valor: unknown): valor is string => typeof valor === "string" && ISO_COM_HORA.test(valor) && paraMs(valor) !== null;

/**
 * Copia o resultado com `<campo>_local` ao lado de cada hora ISO (menos dentro de `conteudo_de_terceiros`, que é texto de outra pessoa).
 * `achou` diz se algum campo ganhou a versão local (aí o resultado leva `fuso` uma vez no topo).
 */
export function comHorasLocais(dados: unknown, agora: number = Date.now()): { dados: unknown; achou: boolean } {
  let achou = false;
  const andar = (valor: unknown): unknown => {
    if (Array.isArray(valor)) return valor.map(andar);
    if (typeof valor !== "object" || valor === null) return valor;
    const saida: Record<string, unknown> = {};
    for (const [chave, v] of Object.entries(valor)) {
      saida[chave] = chave === "conteudo_de_terceiros" ? v : andar(v);
      if (CAMPOS_DE_HORA.has(chave) && ehHoraIso(v) && !(`${chave}_local` in (valor as object))) {
        saida[`${chave}_local`] = formatarLocal(v, agora);
        achou = true;
      }
    }
    return saida;
  };
  const dados2 = andar(dados);
  return { dados: dados2, achou };
}
