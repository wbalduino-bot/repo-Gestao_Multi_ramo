import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';

import { lstat } from 'node:fs/promises';

import { PrismaService } from '../prisma/prisma.service.js';

import {
  ArmazenamentoLocalNotasCompra,
} from './armazenamento-notas-compra.service.js';

import {
  ExecutorCicloUploadOcr,
} from './executar-ciclo-upload-ocr.js';

const INTERVALO_PADRAO_MS = 5000;
const INTERVALO_MINIMO_MS = 3000;
const INTERVALO_MAXIMO_MS = 60000;

/**
 * Agendador de documentos enviados pelo navegador.
 *
 * Diferentemente do monitor legado, este serviço
 * não observa diretórios nem cadastra novas notas.
 *
 * Ele apenas coordena documentos previamente
 * registrados e liberados na fila PostgreSQL.
 *
 * O processamento fica desativado por padrão.
 */
@Injectable()
export class AgendadorUploadOcrService
  implements OnApplicationBootstrap, OnModuleDestroy {

  private readonly logger = new Logger(
    AgendadorUploadOcrService.name,
  );

  private readonly executor =
    new ExecutorCicloUploadOcr();

  private temporizador?: NodeJS.Timeout;
  private cicloAtual?: Promise<void>;

  private encerrado = false;
  private habilitado = false;

  private intervaloMs = INTERVALO_PADRAO_MS;

  private armazenamento?:
    ArmazenamentoLocalNotasCompra;

  private python?: string;
  private ocrPilotoHabilitado = false;

  constructor(
    private readonly prisma: PrismaService,
  ) {}

  /**
   * Configura a execução somente quando:
   *
   * - o ambiente é development;
   * - existe autorização explícita;
   * - o armazenamento privado está configurado;
   * - o diretório existe e não é link simbólico;
   * - o interpretador Python está configurado.
   *
   * Testes e produção não iniciam automaticamente
   * o processamento local.
   */
  async onApplicationBootstrap(): Promise<void> {
    if (
      process.env.NODE_ENV !== 'development' ||
      process.env.NOTAS_COMPRA_UPLOAD_OCR_AUTOMATICO !== '1'
    ) {
      return;
    }

    const raiz =
      process.env.NOTAS_COMPRA_UPLOAD_RAIZ?.trim();

    const repositorio =
      process.env.NOTAS_COMPRA_UPLOAD_REPOSITORIO?.trim();

    const python =
      process.env.NOTAS_COMPRA_PYTHON?.trim();

    if (!raiz || !repositorio || !python) {
      this.logger.warn(
        'Agendador OCR desativado: configuração incompleta.',
      );
      return;
    }

    /**
     * Exige um intervalo inteiro e limitado.
     *
     * Isso impede ciclos excessivamente frequentes
     * por erro de configuração do ambiente.
     */
    const intervaloConfigurado =
      process.env.NOTAS_COMPRA_UPLOAD_OCR_INTERVALO_MS;

    const intervalo = intervaloConfigurado
      ? Number(intervaloConfigurado)
      : INTERVALO_PADRAO_MS;

    if (
      !Number.isInteger(intervalo) ||
      intervalo < INTERVALO_MINIMO_MS ||
      intervalo > INTERVALO_MAXIMO_MS
    ) {
      this.logger.warn(
        'Agendador OCR desativado: intervalo inválido.',
      );
      return;
    }

    let armazenamento: ArmazenamentoLocalNotasCompra;

    try {
      armazenamento = new ArmazenamentoLocalNotasCompra(
        raiz,
        repositorio,
      );

      /**
       * O diretório privado deve existir antes
       * da inicialização do agendador.
       *
       * Não cria diretórios automaticamente.
       */
      const informacoes = await lstat(raiz);

      if (
        !informacoes.isDirectory() ||
        informacoes.isSymbolicLink()
      ) {
        throw new Error(
          'Diretório privado inválido.',
        );
      }
    } catch {
      this.logger.warn(
        'Agendador OCR desativado: armazenamento inválido.',
      );
      return;
    }

    this.armazenamento = armazenamento;
    this.python = python;
    this.intervaloMs = intervalo;

    this.ocrPilotoHabilitado =
      process.env.NOTAS_COMPRA_OCR_PILOTO === '1';

    this.habilitado = true;

    this.logger.log(
      'Agendador de uploads OCR habilitado no ambiente local.',
    );

    this.agendar(0);
  }

  /**
   * Agenda um ciclo somente após o anterior
   * terminar.
   *
   * Utiliza setTimeout em vez de setInterval
   * para não acumular execuções durante OCRs
   * demorados.
   */
  private agendar(atrasoMs: number): void {
    if (this.encerrado || !this.habilitado) {
      return;
    }

    this.temporizador = setTimeout(() => {
      if (
        this.encerrado ||
        !this.armazenamento ||
        !this.python
      ) {
        return;
      }

      /**
       * Mantém referência à execução em andamento
       * para permitir desligamento controlado.
       */
      this.cicloAtual = this.executarCiclo();
    }, atrasoMs);

    /**
     * O temporizador não deve manter a aplicação
     * Node.js ativa quando os demais serviços
     * já tiverem sido encerrados.
     */
    this.temporizador.unref();
  }

  /**
   * Executa um único ciclo da fila OCR.
   *
   * As reservas e publicações continuam protegidas
   * pelas operações atômicas do PostgreSQL.
   *
   * Não confirma notas nem movimenta estoque.
   */
  private async executarCiclo(): Promise<void> {
    try {
      const resultado = await this.executor.executar(
        this.prisma,
        this.armazenamento!,
        this.python!,
        this.ocrPilotoHabilitado,
      );

      if (resultado.situacao === 'PROCESSADO') {
        this.logger.log(
          'Ciclo OCR finalizado. Resultado: ' +
          resultado.resultado,
        );
      }

      if (
        resultado.situacao !== 'OCUPADO' &&
        'reservasEsgotadasEncerradas' in resultado &&
        resultado.reservasEsgotadasEncerradas > 0
      ) {
        this.logger.warn(
          'Reservas OCR esgotadas encerradas: ' +
          resultado.reservasEsgotadasEncerradas,
        );
      }
    } catch {
      /**
       * Não expõe dados fiscais, tokens de reserva
       * ou caminhos internos nos logs.
       *
       * Reservas não concluídas continuam sujeitas
       * às regras de expiração do PostgreSQL.
       */
      this.logger.warn(
        'Falha operacional durante ciclo OCR. ' +
        'A fila será consultada novamente.',
      );
    } finally {
      if (!this.encerrado) {
        this.agendar(this.intervaloMs);
      }
    }
  }

  /**
   * Finaliza o agendador durante o encerramento
   * controlado da aplicação NestJS.
   *
   * Cancela o próximo ciclo e aguarda
   * a execução atualmente em andamento.
   */
  async onModuleDestroy(): Promise<void> {
    this.encerrado = true;
    this.habilitado = false;

    clearTimeout(this.temporizador);

    await this.cicloAtual;
  }
}
