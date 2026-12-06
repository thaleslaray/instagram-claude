// Espaçadores de chamadas. Cada API da Meta tem o seu teto, então cada uma tem o seu espaçador:
// - leitura (Conversations API: ler conversas e mensagens): 2 chamadas por segundo, então 500 ms entre uma e a seguinte;
// - envio (Send API: POST em /messages, texto, link, reação): até 100 por segundo; o servidor usa 100 ms (10 por segundo,
//   um décimo do teto, deixando folga);
// - envio de mídia por DM (áudio e vídeo): até 10 por segundo; o servidor usa 200 ms (5 por segundo).
// Resposta no privado a um comentário: além do espaçador de envio, no máximo 700 por hora (a Meta aceita 750).
// Resposta PÚBLICA a comentário (a autorização em massa de comentários, 0.7.0): não é Send API; 200 ms (5 por segundo), um ritmo
// conservador para não parecer spam.
// O relógio e a espera são trocáveis para os testes usarem um relógio falso.

export const INTERVALO_CONVERSAS_MS = 500;
export const INTERVALO_ENVIO_MS = 100;
export const INTERVALO_ENVIO_MIDIA_MS = 200;
export const INTERVALO_COMENTARIO_MS = 200;
/** A Meta aceita 750 respostas no privado por hora; o servidor para em 700. */
export const LIMITE_PRIVADOS_POR_HORA = 700;

export interface OpcoesEspacador {
  /** Intervalo mínimo entre o início de duas chamadas. Padrão 500 ms. */
  intervaloMs?: number;
  /** Relógio em ms. Padrão `Date.now`. */
  agora?: () => number;
  /** Espera `ms`. Padrão: `setTimeout`, que respeita o `signal`. */
  dormir?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export interface Espacador {
  /** Resolve quando já passou o intervalo desde a chamada anterior. As chamadas entram em fila. */
  esperar(signal?: AbortSignal): Promise<void>;
}

function dormirDeVerdade(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolver, rejeitar) => {
    if (signal?.aborted) return rejeitar(signal.reason);
    const fim = () => {
      signal?.removeEventListener("abort", aoAbortar);
      resolver();
    };
    const tempo = setTimeout(fim, ms);
    const aoAbortar = () => {
      clearTimeout(tempo);
      rejeitar(signal!.reason);
    };
    signal?.addEventListener("abort", aoAbortar, { once: true });
  });
}

export function criarEspacador(opcoes: OpcoesEspacador = {}): Espacador {
  const intervalo = opcoes.intervaloMs ?? INTERVALO_CONVERSAS_MS;
  const agora = opcoes.agora ?? Date.now;
  const dormir = opcoes.dormir ?? dormirDeVerdade;
  let fila: Promise<void> = Promise.resolve();
  let liberaEm = Number.NEGATIVE_INFINITY;
  return {
    esperar(signal) {
      const vez = fila.then(async () => {
        const falta = liberaEm - agora();
        if (falta > 0) await dormir(falta, signal);
        liberaEm = agora() + intervalo;
      });
      fila = vez.catch(() => undefined);
      return vez;
    },
  };
}

/** Espaçador da Send API (texto, link, reação): 100 ms entre uma chamada de envio e a seguinte. */
export const criarEspacadorDeEnvio = (opcoes: Omit<OpcoesEspacador, "intervaloMs"> = {}): Espacador => criarEspacador({ ...opcoes, intervaloMs: INTERVALO_ENVIO_MS });
/** Espaçador do envio de mídia por DM (áudio e vídeo têm teto menor na Send API): 200 ms. */
export const criarEspacadorDeEnvioDeMidia = (opcoes: Omit<OpcoesEspacador, "intervaloMs"> = {}): Espacador => criarEspacador({ ...opcoes, intervaloMs: INTERVALO_ENVIO_MIDIA_MS });

/** Espaçador da resposta pública a comentário na autorização em massa: 200 ms entre uma resposta e a seguinte. */
export const criarEspacadorDeComentario = (opcoes: Omit<OpcoesEspacador, "intervaloMs"> = {}): Espacador => criarEspacador({ ...opcoes, intervaloMs: INTERVALO_COMENTARIO_MS });

/** Contador de uma janela deslizante de 1 hora (só em memória: reiniciar o servidor zera, a Meta não). */
export interface ContadorPorHora {
  /** Conta uma tentativa agora. Passou do limite na última hora: não conta e diz quando abre vaga. */
  tentar(): { ok: true } | { ok: false; limite: number; libera_em_ms: number };
  /** Quantas tentativas contam na última hora. */
  usadas(): number;
}

export function criarContadorPorHora(opcoes: { limite?: number; agora?: () => number } = {}): ContadorPorHora {
  const limite = opcoes.limite ?? LIMITE_PRIVADOS_POR_HORA;
  const agora = opcoes.agora ?? Date.now;
  const HORA = 3_600_000;
  const marcas: number[] = [];
  const limpar = (t: number) => {
    while (marcas.length > 0 && t - marcas[0]! >= HORA) marcas.shift();
  };
  return {
    tentar() {
      const t = agora();
      limpar(t);
      if (marcas.length >= limite) return { ok: false, limite, libera_em_ms: marcas[0]! + HORA - t };
      marcas.push(t);
      return { ok: true };
    },
    usadas() {
      limpar(agora());
      return marcas.length;
    },
  };
}
