# Orientações para agentes

## Uso eficiente de tokens

O objetivo é reduzir contexto e repetição sem trocar qualidade, segurança ou evidência por
economia. Quando uma verificação adicional puder mudar materialmente o resultado, faça-a.

### 1. Inspeção do repositório

- Comece por `rg` e `rg --files`; leia somente os arquivos e intervalos necessários.
- Prefira trechos de até aproximadamente 200 linhas. Não imprima arquivos inteiros quando uma
  busca ou intervalo responder à pergunta.
- Limite a saída das ferramentas a cerca de 2.000 tokens por padrão. Aumente apenas quando o
  conteúdo adicional for necessário para decidir ou validar.
- Resuma descobertas; não repita código ou resultados que já estejam no contexto.

### 2. Logs e processos demorados

- Redirecione logs extensos e barras de progresso para arquivo. Traga à conversa somente estado,
  percentual, erro e as últimas linhas relevantes.
- Não consulte repetidamente um estado inalterado. Faça uma verificação após um intervalo
  razoável e compare com a anterior.
- Se um download, build, geração ou teste longo não exigir intervenção do agente, registre:
  comando/processo, identificador da sessão, log, estágio atual e próxima verificação.
- Nessa situação, libere o turno imediatamente. O usuário pode pedir a continuidade quando o
  processo terminar; não mantenha a conversa aberta apenas para aguardar.
- Antes de liberar o turno, encerre recursos que não precisam continuar, especialmente GPU.
  Não encerre o processo que o usuário precisa aguardar.

### 3. Estratégia de testes

Use esta escada, interrompendo no primeiro erro relevante:

1. teste unitário ou integração diretamente relacionado à alteração;
2. typecheck do pacote afetado;
3. build do pacote afetado;
4. suíte completa uma vez, no fechamento, quando o risco justificar.

- Não repita toda a suíte para investigar um único teste. Execute o teste isolado.
- Para teste reconhecidamente instável, faça no máximo uma repetição isolada, registre a
  instabilidade e preserve a saída essencial do erro.
- Saídas bem-sucedidas devem ser resumidas por quantidade; não liste cada caso se a lista não
  acrescentar informação.

### 4. Geração e avaliação visual

- Use uma matriz pequena e controlada: mesmo prompt, seed e resolução, variando apenas o fator
  estudado.
- Comece com baseline e configuração recomendada. Só gere extremos se o resultado puder mudar a
  decisão.
- Reaproveite modelos e referências já carregados. Evite reinicializações desnecessárias.
- Avalie com critérios visuais e, quando útil, uma métrica objetiva; nenhuma métrica isolada
  substitui inspeção visual.
- Se a ferramenta visual estiver indisponível, não repita a mesma tentativa no turno. Valide por
  build/teste e registre a limitação.

### 5. Comunicação durante o trabalho

- Atualizações devem informar apenas mudança de estado, decisão, resultado parcial ou bloqueio.
- Não repita percentuais, mensagens ou planos inalterados.
- Em tarefas ativas, mantenha o usuário informado sem despejar logs. Em espera autônoma, aplique
  a regra de liberar o turno.
- Quando o usuário pedir status, informe: concluído, em andamento, pendente, riscos e próximo
  passo. Não reinicie trabalho já concluído.

### 6. Critério de conclusão

Antes de finalizar, confirme de forma proporcional ao risco:

- arquivos alterados e ausência de mudanças acidentais;
- testes/typecheck/build aplicáveis;
- comportamento real quando houver integração externa ou GPU;
- processos e recursos deixados ativos;
- limitações, testes instáveis e trabalho realmente pendente.

O relatório final deve ser curto, apontar evidências e citar arquivos relevantes. Não inclua o
histórico completo de execução.

## GitHub: repositórios privados de organizações

Não acesse nem altere repositórios privados pertencentes a organizações sem uma ordem direta e
expressa do usuário para o repositório e a ação específicos. Isso inclui consultar conteúdo ou
metadados, clonar, fazer fetch ou pull, criar forks ou branches, modificar arquivos, fazer push e
abrir ou alterar issues e pull requests.

Autenticação no GitHub CLI, disponibilidade de permissões ou uma solicitação genérica para
trabalhar no GitHub não constituem essa autorização. Se a visibilidade ou a propriedade de um
repositório não estiver clara, confirme-as sem acessar o conteúdo privado e peça autorização
expressa antes de prosseguir.

Esta restrição não impede o trabalho solicitado em repositórios públicos nem em repositórios
pessoais do usuário.
