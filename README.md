# Local AI Studio

> Para trabalho assistido por agentes, siga [AGENTS.md](AGENTS.md), que define a política de
> eficiência de tokens, processos longos, testes e validação sem reduzir a qualidade.

Interface local em React/TypeScript para prompts em português brasileiro. Possui
chat (Ollama), imagem (SDXL), vídeo (Wan 2.2) e relatórios empresariais,
sem exigir edição manual
dos workflows.

O frontend e o backend são aplicações separadas, mesmo no uso local. Essa estrutura
permite evoluir o projeto para consumir VRAM de uma máquina na nuvem. Atualmente,
o backend escuta apenas no computador do usuário e as gerações dependem dos modelos
locais configurados neste guia. A API local aceita requisições destinadas a
`localhost` ou `127.0.0.1` e recusa origens externas no navegador.
Uma futura conexão com backend na nuvem exigirá autenticação e transporte seguro.

## Ambiente local de IA

Configure o ComfyUI, os modelos e os workflows de API no diretório de IA do usuário.
O servidor aceita os caminhos abaixo por variável de ambiente.

| O que | Caminho em `~/ai` | Variável |
| --- | --- | --- |
| Launcher do ComfyUI | `config/run-comfyui.sh` | `COMFY_LAUNCHER` |
| Workflow de vídeo (Wan 2.2) | `workflows/wan22-ti2v-5b-phase06-api.json` | `COMFY_VIDEO_WORKFLOW` |
| Workflow de imagem (SDXL) | `workflows/sdxl-phase05-api.json` | `COMFY_IMAGE_WORKFLOW` |
| Saída de imagens e vídeos | `outputs/images` | `COMFY_OUTPUT_DIR` |

## Instalação passo a passo

Os comandos abaixo usam Ubuntu, GPU NVIDIA com driver compatível, Python 3.13,
`uv`, `hf` (Hugging Face CLI), FFmpeg, Node.js 24 e pnpm 12. Os modelos são
baixados separadamente e estão sujeitos às condições de uso de seus autores.
Execute os comandos a partir da raiz deste repositório quando houver caminhos
relativos como `config/` ou `workflows/`.
Instale `uv` e `hf` seguindo as instruções oficiais antes de baixar os modelos.
[Instalação do uv](https://docs.astral.sh/uv/getting-started/installation/)
e [instalação do hf](https://huggingface.co/docs/huggingface_hub/en/installation).

### 1. Estrutura de IA

Clone o projeto e entre na pasta:

```bash
mkdir -p ~/projects
git clone https://github.com/Michaelmascarenhas90/local-ai-studio-public.git ~/projects/local-ai-studio-public
cd ~/projects/local-ai-studio-public
```

Copie os arquivos de configuração e os workflows fornecidos com este projeto:

```bash
mkdir -p ~/ai/{config,workflows,outputs/images,models/{checkpoints,diffusion_models,text_encoders,vae,loras,clip_vision,ipadapter}}
cp config/run-comfyui.sh config/local-ai-ollama.service ~/ai/config/
cp workflows/*.json ~/ai/workflows/
sed "s|__AI_HOME__|$HOME/ai|" config/extra_model_paths.yaml > ~/ai/config/extra_model_paths.yaml
chmod +x ~/ai/config/run-comfyui.sh
```

### 2. ComfyUI

```bash
git clone https://github.com/Comfy-Org/ComfyUI.git ~/ai/apps/ComfyUI
```

```bash
cd ~/ai/apps/ComfyUI && git checkout 540a82ee
```

```bash
cd ~/ai/apps/ComfyUI && uv venv --python 3.13 .venv
```

```bash
cd ~/ai/apps/ComfyUI && uv pip install --python .venv torch torchvision torchaudio --index-url https://download.pytorch.org/whl/cu132
```

```bash
cd ~/ai/apps/ComfyUI && uv pip install --python .venv -r requirements.txt
```

O `~/ai/config/run-comfyui.sh` aponta para os modelos em `~/ai/models` e escuta só em
`127.0.0.1:8188`. Não é preciso iniciar o ComfyUI à mão: o backend do studio o
inicia e encerra sob demanda.

SageAttention (atenção mais rápida; o backend liga `--use-sage-attention` por padrão). Use
`--no-deps` para não trocar o PyTorch:

```bash
cd ~/ai/apps/ComfyUI && uv pip install --python .venv --no-deps sageattention==1.0.6
```

Interpolação de quadros (usada pelo modo **Rápido**). O node fica fixado no commit revisado e
**não** se roda o `install.py` dele, que instala pacotes por conta própria. O modelo RIFE vem do
release do próprio autor; o node o carregaria com `torch.load(weights_only=False)`, por isso a
soma SHA-256 é conferida antes de usar:

```bash
git clone https://github.com/Fannovel16/ComfyUI-Frame-Interpolation ~/ai/apps/ComfyUI/custom_nodes/ComfyUI-Frame-Interpolation
```

```bash
cd ~/ai/apps/ComfyUI/custom_nodes/ComfyUI-Frame-Interpolation && git checkout 26545cc && mkdir -p ckpts/rife && curl -L -o ckpts/rife/rife47.pth https://github.com/Fannovel16/ComfyUI-Frame-Interpolation/releases/download/models/rife47.pth
```

```bash
echo "6a8a825ab2750558bdd20dcced386fd82b7222c7ba58c11d3b611d9c44f1be63  $HOME/ai/apps/ComfyUI/custom_nodes/ComfyUI-Frame-Interpolation/ckpts/rife/rife47.pth" | sha256sum -c
```

### 3. Modelos de imagem e vídeo

Baixados no cache do Hugging Face dentro de `~/ai` e ligados por link simbólico às
pastas que o ComfyUI lê (`hf download --quiet` imprime só o caminho do arquivo baixado):

```bash
export HF_HOME=~/ai/cache/huggingface
ln -s "$(hf download stabilityai/stable-diffusion-xl-base-1.0 sd_xl_base_1.0.safetensors --quiet)" ~/ai/models/checkpoints/
ln -s "$(hf download Comfy-Org/Wan_2.2_ComfyUI_Repackaged split_files/diffusion_models/wan2.2_ti2v_5B_fp16.safetensors --quiet)" ~/ai/models/diffusion_models/
ln -s "$(hf download Comfy-Org/Wan_2.2_ComfyUI_Repackaged split_files/vae/wan2.2_vae.safetensors --quiet)" ~/ai/models/vae/
ln -s "$(hf download Comfy-Org/Wan_2.1_ComfyUI_repackaged split_files/text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors --quiet)" ~/ai/models/text_encoders/
ln -s "$(hf download Kijai/WanVideo_comfy FastWan/Wan2_2_5B_FastWanFullAttn_lora_rank_128_bf16.safetensors --quiet)" ~/ai/models/loras/
```

O último é o LoRA FastWan (660 MB, destilação do FastVideo, Apache-2.0), usado pelo modo
**Rápido**. São ~25 GB no total. Mantenha ao menos 75 GiB livres.

Referência de identidade para imagens usa IP-Adapter FaceID Plus v2. O node está fixado no
commit validado; InsightFace e ONNX Runtime rodam a detecção no CPU para não disputar os 8 GB
de VRAM com o SDXL:

```bash
git clone https://github.com/cubiq/ComfyUI_IPAdapter_plus.git ~/ai/apps/ComfyUI/custom_nodes/ComfyUI_IPAdapter_plus
cd ~/ai/apps/ComfyUI/custom_nodes/ComfyUI_IPAdapter_plus && git checkout a0f451a5113cf9becb0847b92884cb10cbdec0ef
cd ~/ai/apps/ComfyUI && uv pip install --python .venv insightface==2.1 onnxruntime-gpu==1.32.0
```

```bash
mkdir -p ~/ai/models/{ipadapter,clip_vision,loras}
hf download h94/IP-Adapter-FaceID ip-adapter-faceid-plusv2_sdxl.bin --local-dir ~/ai/models/ipadapter
hf download h94/IP-Adapter-FaceID ip-adapter-faceid-plusv2_sdxl_lora.safetensors --local-dir ~/ai/models/loras
hf download h94/IP-Adapter models/image_encoder/model.safetensors --local-dir /tmp/ipadapter-clip
mv /tmp/ipadapter-clip/models/image_encoder/model.safetensors ~/ai/models/clip_vision/CLIP-ViT-H-14-laion2B-s32B-b79K.safetensors
```

Em `~/ai/config/extra_model_paths.yaml`, a raiz deve conter
`ipadapter: models/ipadapter`, além de `clip_vision` e `loras`. Na primeira validação o
InsightFace baixa localmente o detector `buffalo_l`.

### 4. Ollama (chat, tradução e modelo de visão)

```bash
mkdir -p ~/ai/apps/ollama && curl -L https://github.com/ollama/ollama/releases/download/v0.40.16/ollama-linux-amd64.tar.zst | tar --zstd -x -C ~/ai/apps/ollama
```

O serviço de usuário copiado para `~/ai/config/local-ai-ollama.service` escuta só
em `127.0.0.1:11434`, guarda os modelos em `~/ai/models/ollama` e descarrega o
modelo após cada resposta:

```bash
mkdir -p ~/.config/systemd/user && cp ~/ai/config/local-ai-ollama.service ~/.config/systemd/user/
```

```bash
systemctl --user daemon-reload && systemctl --user enable --now local-ai-ollama.service
```

Modelos usados pelo studio (chat, código e visão):

```bash
for m in qwen3:8b qwen2.5-coder:7b qwen2.5vl:7b; do ~/ai/apps/ollama/bin/ollama pull "$m"; done
```

### 5. FFmpeg

O roteiro de vídeo junta as cenas com o `ffmpeg` do sistema:

```bash
sudo apt install ffmpeg
```

### 6. Local AI Studio

Com Node.js 24 e pnpm 12 (via Corepack), instale as dependências:

```bash
corepack enable && pnpm install
```

O script `prepare` ativa os hooks locais de proteção da branch principal quando há um checkout Git.

Para contribuir, crie uma branch e envie uma pull request.

### 7. Opcional: ventoinhas do notebook

Só para o Acer Predator PH315-54: veja [`ops/README.md`](ops/README.md).

## Executar

Com o Ollama ativo (`systemctl --user status local-ai-ollama.service`):

```bash
cd ~/projects/local-ai-studio-public && pnpm dev
```

Abra o endereço `Local` exibido pelo Vite no terminal (normalmente <http://127.0.0.1:5173>).
Se essa porta estiver ocupada, o Vite escolherá a próxima disponível. Testes e verificação: `pnpm test`, `pnpm typecheck` e
`pnpm build`.
Após alterar o código do servidor, reinicie `pnpm dev` para carregar a mudança.

O backend inicia o ComfyUI automaticamente quando uma geração de imagem ou vídeo
é solicitada. Ao terminar, chama `/free` para descarregar os modelos e encerra a
instância do ComfyUI que ele próprio iniciou. Se já havia um ComfyUI externo, ele
apenas libera modelos e não encerra processos alheios. No modo texto, o Ollama
recebe `keep_alive: 0` para descarregar o modelo após responder.

## Servidor MCP (gerar pelo Claude)

`apps/mcp` é um servidor MCP (stdio) que deixa um assistente, como o Claude Code, gerar
imagens e vídeos pelo studio: ele escreve os prompts, envia à API local, espera a fila e
recebe prévias em JPEG (a imagem, ou início, meio e fim do vídeo) para avaliar e refazer.
Tudo continua passando pelo backend: fila da GPU, proteção térmica, histórico e saídas em
`~/ai/outputs/images/local-ai-studio/`. Nada sai da máquina além do que o assistente vê.

Ferramentas: `studio_status`, `generate_image`, `generate_video` (clipe, roteiro com
`scenes`, imagem de referência com `referenceRunId`, personagem com `characterId`),
`get_run`, `list_runs`, `list_characters` e `interrupt_run`.

A API precisa estar no ar (`pnpm dev`, ou só o backend com
`pnpm --filter @local-ai-studio/server dev`). As prévias usam o `ffmpeg`/`ffprobe` do sistema.

- **Neste projeto:** o `.mcp.json` da raiz já registra o servidor; o Claude Code pergunta
  se deve ativá-lo ao abrir a pasta.
- **Em qualquer pasta:**

```bash
claude mcp add --scope user local-ai-studio -- ~/projects/local-ai-studio-public/apps/mcp/node_modules/.bin/tsx ~/projects/local-ai-studio-public/apps/mcp/src/index.ts
```

Variáveis: `STUDIO_API_URL` (padrão `http://127.0.0.1:3001`) e `COMFY_OUTPUT_DIR` (só para
mostrar o caminho dos arquivos; padrão `~/ai/outputs/images`). Testes: `pnpm --filter
@local-ai-studio/mcp test`.

## Dados e resultados

O servidor grava o histórico, conversas, referências, personagens e métricas em
`$XDG_STATE_HOME/local-ai-studio` (por padrão, `~/.local/state/local-ai-studio`).
Os caminhos abaixo são relativos a esse diretório. Para usar uma instalação anterior,
aponte `RUNS_FILE` para o antigo `data/runs.json`. Os demais dados usam a mesma pasta
por padrão. Ao compartilhar o projeto, exclua também mídias geradas, logs e cópias de segurança.

- Histórico do aplicativo: `runs.json` (modo 600, ignorado pelo Git).
- Imagem, Vídeo e Relatório exibem históricos próprios com rolagem infinita: cada painel
  carrega 5 registros por vez (`GET /api/runs?limit=5&kind=image&cursor=<createdAt|id>`,
  com `total` e `active`). Tarefas de personagem aparecem no histórico de Vídeo.
  O Chat mantém a lista de conversas e mostra as interações antigas de texto em uma
  seção separada. A atualização periódica busca só a janela já carregada; sem
  `limit`, a rota devolve a lista inteira.
- As métricas registram estado, duração, ajustes e recursos da máquina. A saída bruta do ComfyUI
  só é gravada se `COMFY_LOG_FILE` indicar um arquivo. Esse diagnóstico pode conter conteúdo enviado.
- Imagens e vídeos: `~/ai/outputs/images/local-ai-studio/`.
- O preview de imagens respeita a proporção do arquivo e limita a altura à tela;
  clicar na imagem ou em “Abrir imagem original em nova guia” mostra o PNG em
  resolução integral. O preview de vídeo também segue a proporção da execução.
- Ao selecionar um item do histórico, o resultado mostra o prompt principal e,
  para imagem/vídeo, o prompt negativo. “Reutilizar no formulário” recupera os
  prompts e parâmetros daquela execução sem gerar automaticamente.
- Workflow-base: `~/ai/workflows/wan22-ti2v-5b-phase06-api.json`.
- Modelos e cache não são copiados para este projeto.
- Excluir uma execução remove o registro do histórico local e os arquivos gerados
  pela execução. Arquivos de personagem usados pela ficha são preservados até a
  exclusão do personagem. Excluir uma conversa remove seu arquivo local.

## Relatórios empresariais

Na aba Relatório, escreva o pedido e anexe arquivos na caixa do prompt (botão, arrastar
ou colar): XLSX, CSV, TSV, PDF, PNG, JPG, TXT ou MD, até 10 arquivos, 20 MB cada e
40 MB no total. O app devolve um painel PNG (indicadores e gráficos) e uma planilha
XLSX com as abas Resumo, Painel, Análises e Dados, com fórmulas ligadas aos dados. Os
resultados ficam em `~/ai/outputs/images/local-ai-studio/reports/`. Os anexos ficam
só em memória e não são gravados no histórico.

- Fontes com as mesmas colunas são empilhadas. Fontes diferentes são juntadas por uma
  coluna em comum, só quando a chave é única em um dos lados; o relatório informa
  quantas linhas casaram e o que ficou de fora.
- Valores numéricos trazidos por junção, como metas por segmento, não entram em somas.
- XLSX, CSV e PDF com tabela em colunas são lidos sem IA. Imagens e PDF escaneado usam
  o modelo de visão (`qwen2.5vl:7b`) e saem marcados para conferência.

- Todos os números são calculados pelo backend. O modelo só escolhe os gráficos e
  redige o comentário, que é filtrado e marcado para revisão humana.
- Sem CSV, o modelo inventa valores e o relatório sai marcado como ilustrativo.
- O painel segue o estilo de BI, mas não é um arquivo `.pbix`. Para usar no Power BI
  Desktop (Windows), importe a aba Dados do XLSX.

## Modelos de geração de vídeo

Na aba Vídeo, escolha FastWan para usar quatro passos e interpolação, Qualidade para
usar o EasyCache ou Original para executar o workflow-base.

- O Rápido depende do LoRA FastWan e do node de interpolação (passos 2 e 3 da instalação). Sem
  eles, a opção aparece indisponível com o que falta, e a API recusa o pedido.
- Execuções anteriores, ou chamadas à API sem `speedMode`, usam o Original.
- Experimentos: `COMFY_WAN_WEIGHT_DTYPE`, `COMFY_VIDEO_EASYCACHE`, `COMFY_VIDEO_LORA`,
  `COMFY_VIDEO_LORA_STRENGTH`, `COMFY_VIDEO_SAMPLER`, `COMFY_VIDEO_SCHEDULER` e
  `COMFY_VIDEO_INTERPOLATE` sobrescrevem o ajuste correspondente em todos os modelos;
  `COMFY_EXTRA_ARGS` troca as flags do ComfyUI (vazio desliga o SageAttention).

## Perfis, tradução e privacidade

Imagem e vídeo oferecem perfis Personalizado, Anime, Aventura e Fotografia
realista. Selecionar um perfil ativa a tradução local
para inglês; é possível
desativá-la ou escolher o modelo tradutor. O pedido original permanece no
histórico junto ao prompt efetivamente enviado. O tradutor é descarregado antes
de carregar o ComfyUI. A fila libera o ComfyUI ao final de cada mídia.
O preset de corpo inteiro equilibrado usa 768×1344, proporção vertical recomendada
para SDXL e área próxima à do preset cinematográfico. Imagens recebem uma nova
seed a cada geração por padrão. Para reproduzir uma
imagem, selecione “Seed fixa” e use a seed registrada nos detalhes da execução.

Vídeos oferecem presets 352×640 (vertical), 432×768 (vertical maior), 640×352 e
512×512. A proporção ajuda o enquadramento, mas não garante corpo inteiro.
Geração de imagem nativa em 2K e upscale ainda não estão implementados.

“Ocultar resultado” remove preview e prompts do resultado e esconde os trechos
do histórico. Vídeos param porque o elemento é removido. A opção permanece na
sessão da guia após recarregar. O formulário de edição e outras guias continuam
independentes.

## Referência de identidade em imagens

Na aba **Imagem**, anexe uma foto PNG, JPG ou WebP de até 12 MB. Antes de enfileirar, o
backend converte a imagem para PNG, remove metadados e usa o mesmo InsightFace do workflow
para exigir exatamente um rosto claro. O arquivo fica em `image-references/` com nome
aleatório e permissão privada; o histórico guarda somente o identificador e permite reutilizar
a referência.

Os níveis Suave, Equilibrada e Forte mudam juntos o peso do FaceID e do LoRA. O prompt e o
perfil fixo continuam ativos e controlam cena, pose, roupa, iluminação e estilo; a referência
é somada a eles. **Equilibrada** é o padrão. FaceID aumenta a consistência visual, mas não é
verificação biométrica nem garantia absoluta de identidade, especialmente em perfil extremo,
rosto pequeno ou estilização forte.

## Roteiro de vídeo e referência de personagem

Na aba Vídeo, selecione “Roteiro” em “Modo do vídeo”. O prompt principal descreve
cenário e personagem e é enviado uma única vez para todas as cenas; cada cena traz
só a ação. São de 1 a 20 cenas, cada uma com 1, 2 ou 3 segundos, sempre a 30 fps.
Opcionalmente, escolha uma imagem concluída em “Imagem de referência”.

Continuidade e consistência:

- A primeira cena parte da referência (se houver). Cada cena seguinte parte do
  **último quadro mantido da cena anterior**, salvo em PNG sem perda direto do
  ComfyUI (`ImageFromBatch` + `SaveImage`), sem recompressão acumulada.
- O quadro 0 de cada trecho (cópia da imagem inicial) é descartado, então não há
  quadro repetido nem “volta à pose” nos cortes.
- Todas as cenas usam a mesma seed. O prompt de cada cena é
  `Action: <ação>` seguido do cenário/personagem.
- A referência é recortada no centro para a proporção do vídeo. Margens pretas ou
  desfocadas foram testadas e geram artefatos nas bordas que o encadeamento
  amplifica; gere a referência numa proporção próxima (ex.: 1344×768 → 640×352).
- Com tradução ativa, prompt, negativo e todas as ações são traduzidos numa única
  chamada antes de carregar o ComfyUI.

Identidade perfeita não é garantida: o encadeamento pode acumular pequenas
variações de cor e detalhe ao longo de muitas cenas.

Execução e recursos:

- O ComfyUI permanece carregado durante todo o roteiro e é liberado ao final. O
  `/free` do ComfyUI sempre descarrega os modelos, por isso não é chamado entre
  cenas; o pico de memória é o de uma cena, e não cresce com o número de cenas.
- Antes de cada cena o backend verifica a máquina: com menos de 3 GiB de RAM
  disponível, libera o ComfyUI por completo antes de continuar; com a GPU a 80 °C
  ou mais, espera esfriar até 70 °C (até 10 min). Durante a geração, um watchdog
  interrompe a cena com GPU acima de 87 °C, em 87 °C por mais de 60 s seguidos (87 °C
  é o alvo em que o próprio driver regula a GPU sob carga longa) ou com RAM abaixo de
  1 GiB. Uma interrupção por hardware é refeita automaticamente uma vez, após esfriar;
  se a interrupção ocorreu na decodificação, o ComfyUI reaproveita a amostragem do cache.
- Antes de cada cena, a pausa para esfriar também considera o pico da cena anterior:
  o sensor cai rápido após a carga, mas o calor acumulado continua.
- O progresso é ponderado pela duração das cenas, só avança com os passos do
  KSampler, nunca regride e mostra a fase atual e uma estimativa de tempo restante
  a partir da primeira cena concluída.
- Ao concluir, o MP4 final fica em `local-ai-studio/story_<id>.mp4` e os trechos,
  quadros e referência temporária (`local-ai-studio/story_<id>/`) são apagados.

Falhas e retomada: se uma cena falhar, a máquina entrar em risco ou o usuário
interromper, o app monta um vídeo parcial com as cenas prontas e preserva os
trechos. “Retomar roteiro” (`POST /api/runs/:id/resume`) continua da primeira cena
pendente, inclusive depois de reiniciar o backend, sem refazer o que já existe.

## Personagem (ficha com vistas)

Na aba Vídeo, em **Personagem**, crie um personagem a partir de uma imagem da aba Imagem
(de preferência de frente, com o rosto visível, na mesma orientação do vídeo). Cada tarefa
passa pela fila da GPU e aparece no histórico.

- **Análise:** o modelo de visão (`qwen2.5vl:7b`) descreve só a aparência fixa (pose e
  cenário são filtrados), descreve o cenário à parte e extrai as cores de referência
  (roupa de cima, de baixo, cabelo).
- **Gerar costas e laterais:** candidatas no SDXL com a aparência e o cenário; um perfil é
  gerado e o outro é o seu espelho (mesmo personagem, lado garantido). Até 3 rodadas; em cada
  rodada o SDXL e o modelo de visão entram na GPU uma vez. “Só as que faltam” preserva as vistas
  existentes. Vistas anexadas por você nunca são substituídas.
- **Gerar corpo inteiro:** outpainting no SDXL a partir da frente (a parte original fica igual).
- **Conferir vistas:** marca cada vista com ✓/⚠ e o motivo.
- O giro 360° com o Wan foi testado e descartado: o modelo mantém a pose inicial.

**Juiz visual** (vistas e cenas): o modelo localiza a pessoa, o app recorta a região e faz
perguntas objetivas (rosto oculto/de lado/de frente, direção do nariz, cores, corpo inteiro,
foto, deformação). Direção e identidade são decididas por regras: rosto oculto = costas,
de lado = perfil; roupa de cima com cor diferente da frente reprova. Notas subjetivas de
“mesmo personagem” foram abandonadas porque o modelo aprovava vistas erradas.
Detalhe técnico: o Ollama redimensiona toda imagem do qwen2.5vl para ~802.816 px
(1344×768 → 1176×672) e as caixas vêm nessa grade.

**Roteiro com personagem:** o planejador (qwen3:8b) define a vista de cada cena; quando a
vista muda e existe imagem dela, a cena começa num corte para essa vista. A aparência entra
no prompt de todas as cenas. Após cada cena, o juiz confere o último quadro e a cena é refeita
com outra seed (até 3 versões) se a roupa mudar ou houver deformação; fica a melhor.

## Recursos da máquina

- Topo da tela: temperatura da GPU e da CPU, RPM das ventoinhas, RAM livre e perfil térmico.
- O monitor usa o sensor do pacote da CPU. Os limites de proteção podem ser configurados por ambiente.
- Para a CPU esquentar menos durante as gerações (ela não é o gargalo do vídeo), dá para
  desligar o turbo até reiniciar: `echo 1 | sudo tee /sys/devices/system/cpu/intel_pstate/no_turbo`
  (`0` religa).
- Ventoinhas e perfil térmico: geridos pela **PredatorSense**. Ao começar a gerar imagem, vídeo
  ou tarefa de personagem, o backend aplica o **Turbo** da Acer (índice 5) com ventoinhas no
  máximo pelo helper dela; quando a fila esvazia (ou o backend é encerrado), volta ao perfil e ao
  modo de ventoinha anteriores. Requer a regra polkit
  [`ops/49-local-ai-studio-predator.rules`](ops/README.md), que libera sem senha só
  `thermal-profile 0–6`, `fan-max` e `fan-auto`; sem ela, o app gera sem Turbo e avisa no log.
  `ACER_TURBO_ON_GENERATE=0` desliga a troca. O Turbo eleva também a potência da CPU e da GPU.
  O topo da tela mostra o perfil Acer real (Quiet, Balanced, Performance, Turbo, Eco) e se as
  ventoinhas estão no máximo ou automáticas; as métricas de vídeo registram "Acer Turbo".
  Se a GPU passar de 80 °C com ventoinha abaixo de 1.000 RPM (`FAN_MIN_RPM`), a geração é
  interrompida.
- Modelo de visão e ComfyUI se revezam na VRAM (`/free` antes da conferência); com menos de
  4 GiB de RAM livre, o ComfyUI é encerrado antes de carregar o modelo de visão.
- Pressão de memória pelo PSI do kernel (`/proc/pressure/memory`): ≥ 10% libera o ComfyUI
  antes da próxima etapa; ≥ 40% (thrashing) interrompe. Swap ocupada, sozinha, não é tratada
  como risco.

## Limites de geração

- Bind exclusivamente em `127.0.0.1`.
- Prompts de imagem e vídeo: até 16.000 caracteres; prompt negativo: até
  8.000. A interface mostra a contagem antes do envio e a API devolve a causa
  específica quando um limite é excedido.
- Imagem: presets SDXL para corpo inteiro alto (704×1408), retrato, quadrado e
  paisagem. Dimensões personalizadas vão de 512 a 1728, em múltiplos de 16,
  com área máxima de 1.048.576 pixels e proporção máxima de 3:1 para proteger
  a VRAM. Vídeo permanece entre 256 e 768 por dimensão.
- Referência de identidade: PNG, JPG ou WebP de até 12 MB, com exatamente uma pessoa e
  rosto detectável de pelo menos 80×80 pixels após normalização.
- O ComfyUI divide prompts longos em blocos CLIP; não há truncamento simples no
  primeiro bloco. Ainda assim, muitos detalhes competem entre si. Para corpo
  inteiro, começar com enquadramento, sujeito e pose em um prompt compacto tende
  a funcionar melhor do que repetir a mesma exigência em vários parágrafos.
- Uma execução por vez na GPU; pedidos adicionais aguardam na fila.
- Clipe único: 17 a 81 quadros, no formato aceito pelo workflow Wan. Roteiro:
  33, 61 ou 93 quadros gerados por cena (1, 2 ou 3 s a 30 fps); 93 quadros ainda
  não tinham validação de VRAM antes do roteiro de 3 s.
- 2 a 60 steps em imagem e vídeo (no modelo Rápido, 4 steps e CFG 1 fixos). Mais passos
  aumentam o custo, sem garantir melhora de fidelidade.
- O navegador não fornece caminhos ou JSON de workflow ao backend.

## Chat

A aba **Chat** conversa com modelos locais do Ollama para tirar dúvidas, planejar
roteiros e gerar código. Modelo padrão: `qwen3:8b`; `qwen2.5-coder:7b` também pode
ser escolhido por conversa.

- Conversas salvas em `chats/<id>.json` (modo 600, fora do Git), com lista
  lateral, renomear e excluir.
- Respostas em tempo real (SSE), com **Parar resposta**, **Gerar outra resposta** e
  **Editar** uma mensagem (descarta o que veio depois). Markdown com tabelas e
  blocos de código com destaque e botão **Copiar**.
- Perfis: Assistente geral, Programador e **Roteirista de vídeo**. Quando o
  Roteirista entrega o roteiro em JSON (`prompt` + `scenes`), aparece o botão
  **Enviar para o Roteiro**, que preenche a aba Vídeo em modo roteiro, 960×544.
- **Diretrizes gerais:** o botão ao lado do perfil permite criar, listar, editar e
  ativar preferências pessoais. As diretrizes ativas são somadas ao perfil fixo no
  prompt de sistema e não substituem suas regras. Elas ficam em
  `chat-directives.json` (modo 600, fora do Git).
- **Pensar antes de responder** (modelos com raciocínio, como o Qwen3): o raciocínio
  aparece num bloco recolhível.
- Contexto de 16k tokens por padrão (`CHAT_NUM_CTX`); com o Qwen3 8B cabe quase todo
  na VRAM. Um medidor mostra o uso estimado. Acima de ~75%, as mensagens antigas
  são resumidas automaticamente pelo próprio modelo e as 6 mais recentes seguem
  literais; o resumo fica visível na conversa.
- GPU compartilhada: o modelo fica carregado por 10 min entre mensagens. Antes de
  qualquer trabalho da fila (imagem, vídeo, relatório), o backend espera a resposta
  em andamento terminar e descarrega os modelos do Ollama. Enquanto a fila trabalha,
  o chat avisa que a GPU está ocupada. O mesmo watchdog térmico/RAM vale para o chat.
## Configuração

Variáveis opcionais: `PORT`, `COMFY_HTTP_URL`, `COMFY_WS_URL`,
`COMFY_VIDEO_WORKFLOW`, `COMFY_IMAGE_WORKFLOW`, `COMFY_LAUNCHER`,
`COMFY_OUTPUT_DIR`, `COMFY_LOG_FILE`, `COMFY_MODELS_DIR`, `COMFY_CUSTOM_NODES_DIR`,
`COMFY_PYTHON`, `IMAGE_REFERENCES_DIR`,
`COMFY_EXTRA_ARGS`, `OLLAMA_HTTP_URL`, `RUNS_FILE`, `METRICS_FILE`, os ajustes de vídeo
listados em "Modelos de geração de vídeo" e os limites de proteção `GPU_PAUSE_TEMP_C` (80),
`GPU_RESUME_TEMP_C` (70), `GPU_CRITICAL_TEMP_C` (87), `GPU_CRITICAL_HOLD_S` (60),
`CPU_PAUSE_TEMP_C` (90), `CPU_RESUME_TEMP_C` (75), `CPU_CRITICAL_TEMP_C` (97),
`CPU_CRITICAL_HOLD_S` (30), `CPU_TJMAX_HOLD_S` (10), `RAM_LOW_MIB` (3072) e `RAM_CRITICAL_MIB` (1024).
