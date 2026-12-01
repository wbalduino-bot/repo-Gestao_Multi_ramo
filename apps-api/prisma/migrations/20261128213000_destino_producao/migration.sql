-- Destino operacional dos produtos de cada empresa.
-- Os registros existentes recebem ENTREGA_DIRETA.
-- Nenhum produto antigo sera classificado automaticamente.

CREATE TYPE "DestinoProducao" AS ENUM (
    'ENTREGA_DIRETA',
    'CHURRASQUEIRA',
    'COZINHA'
);

-- Configuracao atual no cadastro do produto.
ALTER TABLE "Produto"
ADD COLUMN "destinoProducao"
    "DestinoProducao"
    NOT NULL
    DEFAULT 'ENTREGA_DIRETA';

-- Destino historico preservado no item do pedido.
ALTER TABLE "ItemPedido"
ADD COLUMN "destinoProducao"
    "DestinoProducao"
    NOT NULL
    DEFAULT 'ENTREGA_DIRETA';
