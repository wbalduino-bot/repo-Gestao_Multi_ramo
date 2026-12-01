"""
Validação estrutural de anexos de notas fiscais de compra.

Responsabilidades:
- Receber os bytes originais pela entrada padrão.
- Identificar PDF, JPEG, PNG e WebP pelo conteúdo.
- Verificar a integridade básica do documento.
- Aplicar limites de tamanho, páginas e resolução.

Este módulo não executa OCR, não interpreta dados fiscais,
não acessa bancos e não realiza movimentações de estoque.

A aplicação NestJS deverá executar este processo com timeout,
limites de concorrência e ambiente de execução restrito.
"""

import io
import json
import math
import sys
import warnings


LIMITE_BYTES = 20 * 1024 * 1024
LIMITE_PIXELS = 16_000_000
LIMITE_PAGINAS = 5


class AnexoInvalido(ValueError):
    """Representa uma rejeição controlada do documento."""


def identificar_formato(conteudo):
    """Identifica o formato pelos bytes, sem confiar na extensão."""

    if conteudo.startswith(b"%PDF-"):
        return "application/pdf"

    if conteudo.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"

    if conteudo.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"

    if (
        conteudo.startswith(b"RIFF")
        and len(conteudo) >= 12
        and conteudo[8:12] == b"WEBP"
    ):
        return "image/webp"

    raise AnexoInvalido("FORMATO_NAO_PERMITIDO")


def validar_pdf(conteudo):
    """
    Abre o PDF e verifica páginas e dimensões.

    Não renderiza páginas nem interpreta informações fiscais.
    Os limites geométricos seguem o leitor OCR existente.
    """
    import pypdfium2 as pdfium

    documento = pdfium.PdfDocument(conteudo)

    try:
        quantidade = len(documento)

        if quantidade < 1 or quantidade > LIMITE_PAGINAS:
            raise AnexoInvalido("QUANTIDADE_PAGINAS_INVALIDA")

        for indice in range(quantidade):
            pagina = documento[indice]

            try:
                largura, altura = pagina.get_size()
            finally:
                pagina.close()

            if (
                not math.isfinite(largura)
                or not math.isfinite(altura)
                or largura <= 0
                or altura <= 0
            ):
                raise AnexoInvalido("DIMENSOES_INVALIDAS")

            escala = min(
                2.0,
                (LIMITE_PIXELS / (largura * altura)) ** 0.5 * 0.95,
            )

            if escala < 0.5:
                raise AnexoInvalido("PAGINA_EXCESSIVA")

        return quantidade

    finally:
        documento.close()


def validar_imagem(conteudo, mime_type):
    """
    Verifica formato, dimensões e decodificação da imagem.

    A verificação inicial do Pillow é complementada por uma
    decodificação completa para detectar arquivos truncados.
    """
    from PIL import Image, ImageFile

    Image.MAX_IMAGE_PIXELS = LIMITE_PIXELS
    ImageFile.LOAD_TRUNCATED_IMAGES = False

    formatos = {
        "image/jpeg": "JPEG",
        "image/png": "PNG",
        "image/webp": "WEBP",
    }

    with warnings.catch_warnings():
        warnings.simplefilter(
            "error",
            Image.DecompressionBombWarning,
        )

        with Image.open(io.BytesIO(conteudo)) as imagem:
            if imagem.format != formatos[mime_type]:
                raise AnexoInvalido("FORMATO_DIVERGENTE")

            if (
                imagem.width <= 0
                or imagem.height <= 0
                or imagem.width * imagem.height > LIMITE_PIXELS
            ):
                raise AnexoInvalido("RESOLUCAO_EXCESSIVA")

            imagem.verify()

        # Reabre o documento para validar a decodificação real.
        with Image.open(io.BytesIO(conteudo)) as imagem:
            imagem.load()

    return 1


def validar(conteudo):
    """Coordena as verificações sem alterar o arquivo recebido."""

    if not conteudo or len(conteudo) > LIMITE_BYTES:
        raise AnexoInvalido("TAMANHO_INVALIDO")

    mime_type = identificar_formato(conteudo)

    if mime_type == "application/pdf":
        paginas = validar_pdf(conteudo)
    else:
        paginas = validar_imagem(conteudo, mime_type)

    return {
        "mimeType": mime_type,
        "paginas": paginas,
    }


if __name__ == "__main__":
    conteudo = sys.stdin.buffer.read(LIMITE_BYTES + 1)

    try:
        resultado = validar(conteudo)
        print(json.dumps(resultado))

    except AnexoInvalido as erro:
        # Retorna somente códigos controlados, sem dados do arquivo.
        print(str(erro), file=sys.stderr)
        sys.exit(1)

    except ImportError:
        print("DEPENDENCIA_INDISPONIVEL", file=sys.stderr)
        sys.exit(2)

    except Exception:
        # Não expõe detalhes internos dos parsers ao solicitante.
        print("DOCUMENTO_INVALIDO", file=sys.stderr)
        sys.exit(1)
