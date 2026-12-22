# Ventoinhas e perfil térmico do Helios 300

## Turbo durante as gerações (PredatorSense)

A PredatorSense (`/opt/predator-sense`) gere perfis e ventoinhas e reaplica o perfil salvo a
cada boot. O Local AI Studio usa o helper dela para ligar o **Turbo** (índice 5, ventoinhas no
máximo) só enquanto gera imagem, vídeo ou tarefas de personagem, e volta ao perfil anterior
quando a fila esvazia.

O helper precisa de root e a PredatorSense o chama via `pkexec` com senha de administrador. Para
o backend fazer a troca sem senha, instale a regra polkit, que libera ao seu usuário, numa
sessão local ativa, só estes comandos exatos:
`predator-sense-helper thermal-profile 0..6`, `fan-max` e `fan-auto`. Qualquer outro uso do
helper (bateria, limites, teclado) continua pedindo senha.

```sh
# Edite uma cópia e atribua o login autorizado entre aspas a localAiStudioAccount.
rule=$(mktemp)
cp ops/49-local-ai-studio-predator.rules "$rule"
nano "$rule"
sudo install -m 0644 "$rule" /etc/polkit-1/rules.d/49-local-ai-studio-predator.rules
rm "$rule"
```

O polkit relê as regras sozinho. Para desfazer, apague
`/etc/polkit-1/rules.d/49-local-ai-studio-predator.rules`.

Antes de cada troca o backend consulta o polkit com `pkcheck`, sem interação, para não abrir
pedido de senha: sem a regra, gera sem Turbo e registra o aviso no log. Ressalva: logo depois de
você autenticar na PredatorSense, o polkit guarda a autorização por alguns minutos
(`auth_admin_keep`) e a consulta pode passar mesmo sem a regra.

## Serviço antigo: `helios-power-fans` (substituído)

O `helios-power-fans.service` acompanhava o perfil selecionado no Ubuntu por meio
do D-Bus do `power-profiles-daemon` e aplicava o perfil térmico Acer e o preset das
ventoinhas. Foi substituído pela PredatorSense e **não deve ser instalado**: as duas
ferramentas disputariam o mesmo perfil. Se estiver instalado, desative:

```sh
sudo systemctl disable --now helios-power-fans.service
```
