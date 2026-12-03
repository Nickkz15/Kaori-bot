# Fallback automático de IA: Gemini → Groq → Grok

## Comportamento

A Kaori mantém o Gemini como provedor principal. Quando a resposta do Gemini falhar por uma condição temporária, ela tenta automaticamente:

1. **Groq** com `openai/gpt-oss-120b` (primeiro fallback).
2. **xAI/Grok** com o modelo já configurado por `XAI_MODEL`, caso `XAI_API_KEY` esteja definida (fallback terciário).
3. Uma resposta local de contingência, se os provedores anteriores não responderem.

A Groq só é chamada para falhas transitórias: resposta vazia, indisponibilidade/erro de servidor, falha de rede, timeout ou limite de requisições. Erros de autenticação/configuração, requisições inválidas e bloqueios de segurança do Gemini não são mascarados por outro modelo.

A requisição da Groq mantém a personalidade da Kaori, o contexto recente da conversa e as instruções de tamanho/menções. Como a documentação dos modelos de raciocínio recomenda evitar mensagens com papel `system`, as instruções de personalidade são incorporadas à mensagem final do usuário. O raciocínio do GPT-OSS não é incluído na mensagem enviada ao Discord.

## Configuração na Railway

Adicione apenas esta variável em **Railway → serviço da Kaori → Variables**:

- `GROQ_API_KEY`: chave secreta criada no GroqCloud.

A variável `GROQ_MODEL` é opcional. Sem ela, o padrão é `openai/gpt-oss-120b`. Não é necessário instalar dependência npm, alterar o Gemini, remover `XAI_API_KEY` ou mudar o restante das variáveis.

Nunca coloque a chave no GitHub, no código, em prints ou mensagens. Depois de salvar a variável, faça o redeploy/restart do serviço para o processo carregar o novo ambiente.

Console: https://console.groq.com/keys

## Modelo e limites

- Modelo padrão: `openai/gpt-oss-120b`.
- Contexto: 131.072 tokens.
- Limite máximo de saída publicado para o modelo: 65.536 tokens.
- A tabela oficial de limites publica para GPT-OSS 120B: 30 requisições/minuto, 1.000/dia, 8.000 tokens/minuto e 200.000 tokens/dia na tabela Free Plan. A própria documentação ressalta que os valores são um resumo e que os limites exatos da organização devem ser conferidos na página **Limits** do GroqCloud, pois podem variar e o provedor pode alterá-los.

O plano gratuito não é ilimitado. Quando a Groq atingir a própria cota, o fluxo ainda tenta xAI se estiver configurado; caso contrário, usa a contingência local da Kaori.

## Verificação após o deploy

1. Confirme no log de inicialização: `Fallback Groq configurado.`
2. Para testar sem esperar uma pane do Gemini, use temporariamente uma chave Gemini inválida apenas em um ambiente de teste, nunca no serviço principal. Não é necessário testar isso na Allied em produção.
3. Em uso real, procure nos logs `groq_ok` quando o fallback for acionado ou `groq_error` quando a Groq falhar.
4. Não compartilhe as chaves nem logs que contenham cabeçalhos de autenticação.

## Referências oficiais

- [Groq GPT-OSS 120B](https://console.groq.com/docs/model/openai/gpt-oss-120b)
- [Groq rate limits](https://console.groq.com/docs/rate-limits)
- [Groq reasoning parameters](https://console.groq.com/docs/reasoning)
- [Groq OpenAI compatibility](https://console.groq.com/docs/openai)
