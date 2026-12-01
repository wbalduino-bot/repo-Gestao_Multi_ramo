import {
  BadRequestException,
  ConflictException,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import {
  Prisma,
  ResultadoAuditoria,
  TipoAtorAuditoria,
} from '@prisma/client';

import { AuditoriaService } from '../auditoria/auditoria.service.js';
import { PrismaService } from '../prisma/prisma.service.js';

import {
  ArmazenamentoLocalNotasCompra,
} from './armazenamento-notas-compra.service.js';

import {
  prepararAnexoNotaCompraLocal,
  type AnexoNotaCompraPreparado,
} from './preparar-anexo-nota-compra.js';

import {
  validarAnexoNotaCompra,
} from './validar-anexo-nota-compra.js';

const UUID =
  /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const logger = new Logger('RegistroUploadNotaCompra');

/**
 * Registra um documento enviado pelo navegador.
 *
 * A empresa e o usuário devem ser obtidos da sessão JWT
 * autenticada, nunca de campos enviados pelo navegador.
 *
 * A função:
 * - verifica duplicidades antes de armazenar;
 * - preserva a restrição única existente no PostgreSQL;
 * - registra documento e auditoria na mesma transação;
 * - descarta o arquivo recém-criado se a transação falhar.
 *
 * Não executa OCR, não confirma recebimento e não
 * movimenta produtos ou estoque.
 *
 * Este fluxo utiliza armazenamento local privado.
 * A implementação S3 terá adaptador próprio.
 */
export async function registrarUploadNotaCompraLocal(
  empresaId: string,
  usuarioId: string,
  nomeOriginal: string,
  conteudo: Buffer,
  armazenamento: ArmazenamentoLocalNotasCompra,
  prisma: PrismaService,
  auditoria: AuditoriaService,
  python?: string,
): Promise<{ id: string; status: 'PENDENTE' }> {
  if (!UUID.test(empresaId) || !UUID.test(usuarioId)) {
    throw new BadRequestException(
      'Identificação da sessão inválida.',
    );
  }

  /**
   * Calcula a identidade do documento antes de armazenar.
   *
   * Esta verificação evita gravações desnecessárias quando
   * a nota já foi cadastrada pelo monitor ou navegador.
   *
   * A restrição única do banco continua obrigatória,
   * pois dois uploads podem ocorrer simultaneamente.
   */
  const identificacao = validarAnexoNotaCompra(
    nomeOriginal,
    conteudo,
  );

  const existente = await prisma.arquivoNotaCompra.findUnique({
    where: {
      empresaId_sha256: {
        empresaId,
        sha256: identificacao.sha256,
      },
    },
    select: { id: true },
  });

  if (existente) {
    throw new ConflictException(
      'Este documento já foi registrado para a empresa.',
    );
  }

  let preparado: AnexoNotaCompraPreparado | null = null;

  try {
    /**
     * A preparação executa a validação estrutural real
     * antes de criar o arquivo no armazenamento privado.
     */
    preparado = await prepararAnexoNotaCompraLocal(
      empresaId,
      nomeOriginal,
      conteudo,
      armazenamento,
      python,
    );

    const { validacao, referencia } = preparado;

    /**
     * Documento e auditoria participam da mesma
     * transação, evitando registros sem rastreabilidade.
     */
    const registro = await prisma.$transaction(async (tx) => {
      const arquivo = await tx.arquivoNotaCompra.create({
        data: {
          empresaId,
          nomeOriginal: validacao.nomeOriginal,
          sha256: validacao.sha256,
          tamanhoBytes: validacao.tamanhoBytes,
          mimeType: validacao.mimeType,
          origemArquivo: 'UPLOAD_WEB',
          armazenamento: 'LOCAL_PRIVADO',
          repositorioArmazenamento:
            referencia.repositorioArmazenamento,
          chaveArmazenamento:
            referencia.chaveArmazenamento,
          enviadoPorId: usuarioId,
          status: 'PENDENTE',

          // A nota fica elegível após o COMMIT da transação.
          // O agendador continua desligado por padrão.
          processamentoDisponivelEm: new Date(),
        },
        select: {
          id: true,
          status: true,
        },
      });

      await auditoria.registrar({
        empresaId,
        atorId: usuarioId,
        tipoAtor: TipoAtorAuditoria.USUARIO_EMPRESA,
        modulo: 'COMPRAS',
        acao: 'ENVIAR_NOTA_COMPRA',
        entidade: 'ARQUIVO_NOTA_COMPRA',
        entidadeId: arquivo.id,
        resultado: ResultadoAuditoria.SUCESSO,
        metadados: {
          origemArquivo: 'UPLOAD_WEB',
          armazenamento: 'LOCAL_PRIVADO',
          mimeType: validacao.mimeType,
          tamanhoBytes: validacao.tamanhoBytes,
          quantidadePaginas: validacao.paginas,
        },
      }, tx);

      return arquivo;
    });

    return {
      id: registro.id,
      status: 'PENDENTE',
    };

  } catch (erro) {
    /**
     * A compensação só atua quando um arquivo novo
     * foi efetivamente criado por esta operação.
     *
     * Nunca remove o documento de um registro
     * preexistente ou de outra empresa.
     */
    if (preparado !== null) {
      try {
        await armazenamento.descartar(
          empresaId,
          preparado.referencia,
        );
      } catch {
        /**
         * Uma falha na compensação não pode ser ignorada.
         * O arquivo poderá exigir reconciliação posterior.
         */
        logger.error(
          'Falha ao compensar upload. ' +
          'Empresa: ' + empresaId +
          '. Chave: ' +
          preparado.referencia.chaveArmazenamento,
        );

        throw new InternalServerErrorException(
          'Falha ao concluir o upload com segurança.',
        );
      }
    }

    if (
      erro instanceof Prisma.PrismaClientKnownRequestError &&
      erro.code === 'P2002'
    ) {
      throw new ConflictException(
        'O documento foi registrado por outra operação.',
      );
    }

    throw erro;
  }
}
