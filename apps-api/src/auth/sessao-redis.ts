/** Um único script serializa verificações, renovação e revogação por sessão.
 * Redis TIME evita divergências entre instâncias da API; o TTL nunca excede o prazo absoluto.
 * Apenas resumos SHA-256 dos segredos são armazenados, inclusive os já consumidos.
 */
export const SCRIPT_SESSAO = `
local k = KEYS[1]
local acao = ARGV[1]
local t = redis.call('TIME')
local agora = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local function ttl()
  local exp = tonumber(redis.call('HGET', k, 'exp'))
  local idle = tonumber(redis.call('HGET', k, 'idle'))
  local last = tonumber(redis.call('HGET', k, 'last'))
  redis.call('PEXPIREAT', k, math.min(exp, last + idle))
end
if acao == 'CRIAR' then
  if redis.call('EXISTS', k) ~= 0 then return 'COLISAO' end
  local exp = agora + tonumber(ARGV[4])
  redis.call('HSET', k, 'meta', ARGV[2], 'atual', ARGV[3], 'exp', exp, 'idle', ARGV[5], 'last', agora, 'rotacoes', 0)
  ttl()
  return tostring(exp)
end
if redis.call('EXISTS', k) == 0 then return 'AUSENTE' end
local meta = redis.call('HGET', k, 'meta')
local exp = tonumber(redis.call('HGET', k, 'exp'))
local idle = tonumber(redis.call('HGET', k, 'idle'))
local last = tonumber(redis.call('HGET', k, 'last'))
if agora >= exp or agora >= last + idle then
  redis.call('DEL', k)
  return 'AUSENTE'
end
if acao == 'VALIDAR' then
  if meta ~= ARGV[2] then return 'INVALIDA' end
  if ARGV[3] == '1' then redis.call('HSET', k, 'last', agora); ttl() end
  return 'OK'
end
local atual = redis.call('HGET', k, 'atual')
local usado = redis.call('HEXISTS', k, 'usado:' .. ARGV[2]) == 1
if acao == 'SAIR' then
  if atual == ARGV[2] or usado then redis.call('DEL', k); return meta end
  return 'INVALIDA'
end
-- Um segredo aleatório incorreto não pode revogar a sessão de terceiros.
if usado then redis.call('DEL', k); return 'REUSO:' .. meta end
if atual ~= ARGV[2] then return 'INVALIDA' end
if acao == 'LER' then return meta end
if acao == 'ROTACIONAR' then
  if meta ~= ARGV[3] then return 'INVALIDA' end
  -- Limita a memória de uma sessão, mesmo se um cliente abusar da renovação.
  if tonumber(redis.call('HGET', k, 'rotacoes')) >= 512 then redis.call('DEL', k); return 'AUSENTE' end
  redis.call('HINCRBY', k, 'rotacoes', 1)
  redis.call('HSET', k, 'usado:' .. atual, '1', 'atual', ARGV[4])
  if ARGV[5] == '1' then redis.call('HSET', k, 'last', agora) end
  ttl()
  return tostring(exp)
end
return 'INVALIDA'
`;
