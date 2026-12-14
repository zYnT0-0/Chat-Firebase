# Chat anônimo (Firebase + Netlify)

Arquivos: `index.html` (login), `register.html`, `chat.html`, `profile.html`, `admin.html`, `dm.html` (redireciona),
`style.css`, `js/` (firebase.js, ui.js, chat.js), `database.rules.json`, `_redirects`.

## Configuração (uma vez)
1. **Firebase > Authentication > Sign-in method**: ative **E-mail/senha** (pode desativar o login Anônimo, não é mais usado).
2. **Firebase > Realtime Database > Regras**: cole o conteúdo de `database.rules.json` e clique em **Publicar**.
3. Não é necessário apagar dados existentes dos usuários para habilitar mensagens de voz.
4. Não é necessário ativar Firebase Storage nem mudar para o plano Blaze. Mensagens de voz curtas são guardadas no Realtime Database para manter compatibilidade com o plano Spark. O limite por gravação é de 30 segundos e 160 KB; esse conteúdo usa a cota do próprio banco.
5. Suba tudo no Netlify (a pasta inteira, incluindo `js/` e `database.rules.json`). O site precisa estar em HTTPS para acessar o microfone.
6. Para conceder acesso de administrador, copie seu UID (Meu perfil > UID) e crie no banco: `admins/SEU_UID = true`.
   (Só dá para criar admin pelo console do Firebase; as regras bloqueiam pelo site.)

## Como funciona
- O nome de usuário vira o e-mail `usuario@chat.local` só para o Firebase Auth. Nenhum e-mail é enviado.
- Ban, silenciar e apagar mensagens são impostos pelas **regras do banco**, não só pelo navegador.
- DMs só entre amigos e só os dois participantes conseguem ler.
- Mensagens de voz são armazenadas como dados pequenos no Realtime Database (até 30 segundos e 160 KB por clipe). Não usa Firebase Storage nem exige o plano Blaze. O espaço e os downloads dos áudios contam para a cota do Realtime Database.

## Novas funções de grupos e aparência
- Em **Realtime Database > Regras**, publique a versão atualizada de `database.rules.json` para habilitar `groups`, `userGroups`, `groupMessages`, `groupTyping` e `settings`.
- Os grupos guardam nome, imagem, criador, lista de membros e administradores no Realtime Database. O criador começa como administrador; administradores podem convidar amigos e remover membros comuns, enquanto somente o criador pode promover/rebaixar administradores. Administradores podem alterar o nome e a imagem do grupo.
- As regras restringem a leitura das informações e mensagens aos membros do grupo. Apenas administradores podem alterar as configurações e a lista de membros.
- Cada usuário pode personalizar as cores principal e secundária dos temas escuro e claro no menu **Personalizar cores**. Essas preferências ficam em `settings/UID/appearance` e acompanham a conta.
- A barra lateral pode ser redimensionada arrastando o divisor ao lado dela; a largura escolhida fica salva no navegador.
- A busca de usuários inclui sugestões aproximadas para pequenas diferenças de digitação.

**Importante:** substitua as regras do Realtime Database pelo arquivo completo incluído nesta versão antes de usar os novos recursos. Não publique `storage.rules` nem ative o plano Blaze: esta versão mantém grupos, preferências e áudios curtos no Realtime Database.

## Silenciar conversas e notificações
- Cada conversa (chat global, grupo ou DM) tem um **sino** no topo: silencia por 1 hora, 8 horas, 1 semana ou até você reativar. Silenciada, a bolinha de não lidas continua, mas sem toast e sem aviso do sistema. Um sininho riscado aparece ao lado do nome na barra lateral. A escolha fica em `settings/UID/mutes`, então vale em todos os seus aparelhos.
- Mensagem nova em outra conversa: aparece um toast (toque para abrir). Com o app em segundo plano, aparece uma **notificação do sistema** (clicar abre a conversa certa).
- A permissão é pedida uma vez, com um toast. Depois dá para gerenciar em **Menu > Notificações** (inclui botão de teste). No iPhone/iPad é preciso instalar o app na tela inicial antes.
- Limite: sem servidor de push (exigiria plano Blaze), os avisos só chegam com o app aberto ou em segundo plano, não com ele totalmente fechado.
- **Publique de novo o `database.rules.json`** (foi adicionado `settings/UID/mutes`) e suba o `sw.js` novo; depois recarregue o app uma vez para atualizar o cache.

## Barra lateral, grupos e canais
- A lateral agora tem três abas: **Geral** (chat global), **Conversas** (DMs e pedidos de amizade) e **Grupos**.
- Em **Grupos**, toque em um grupo para abrir a visão dele: cabeçalho com imagem, nome e quantidade de membros, categorias recolhíveis e canais indentados. O canal ativo fica destacado e os canais continuam claramente ligados ao grupo.
- A aba escolhida fica salva no navegador. No celular, o menu lateral usa as mesmas abas.
- Para administradores, o botão de engrenagem abre as configurações do grupo divididas em **Geral | Canais | Convite | Membros | Arquivos**.

## Reações
- O botão de reação não aparece mais embaixo de todas as mensagens. Toque ou clique na mensagem para abrir as ferramentas e escolher **Reagir**; no celular, um toque longo já abre o seletor de emojis.
- As reações existentes continuam aparecendo como chips abaixo do balão.

## Arquivos e anexos
- Qualquer tipo de arquivo pode ser enviado nos canais de mídia dos grupos (não apenas PDF, Markdown e TXT).
- O dono do app define em **Painel admin > Ajustes > Arquivos** se o envio está liberado, o teto por arquivo (**2 MB**, **5 MB** ou **7 MB**) e se executáveis são permitidos.
- Cada administrador de grupo pode reduzir o limite, desligar o envio ou permitir apenas administradores. O limite efetivo é sempre o menor entre o global, o do grupo e o teto técnico.
- O painel admin também ganhou a restrição **Enviar arquivos** por usuário.
- **Segurança:** executáveis e instaladores (`.exe`, `.msi`, `.bat`, `.cmd`, `.ps1`, `.jar`, `.apk`, `.dmg` etc.) ficam bloqueados por padrão. O download é sempre forçado pelo navegador (nada é aberto direto na página). O Firebase **não** verifica vírus: para antivírus real seria necessário Firebase Storage + Cloud Functions no plano Blaze.
- **7 MB é o maior limite seguro** no Realtime Database gratuito (base64 + string máxima de ~10 MB). Acima disso, só com Firebase Storage.
- Publique novamente o `database.rules.json`: foram adicionados `config/uploads`, `groups/ID/settings/uploads`, a restrição `users/UID/restrictions/uploads` e a validação de anexos de qualquer tipo.

## Prévia do YouTube
- Links de vídeo viram um cartão compacto com miniatura, botão **Assistir** e carregamento com esqueleto. Quando a mensagem é só o link, a URL crua não aparece mais.

## Celular
- Configurações do grupo em abas, com cabeçalho e rodapé fixos.
- Painel admin com estatísticas em faixa horizontal, abas fixas com ícones, três ações principais por usuário e o restante no menu **⋯**.
- Ajustes do app em sub-abas: **Chat | Moderação | Cadastro | Aviso | Arquivos**.
- O botão voltar do Android fecha modais, menus e o painel lateral antes de sair do app.

## Limite de envio, busca e atalhos
- **Painel admin > Chat global**: escolha o limite de envio (1 mensagem a cada 3 s, 5 s, 10 s, 30 s ou 1 min; admins não são limitados) e, se quiser, feche o chat global para escrita. Isso é imposto pelas regras do banco (`config/global` e `globalLast/UID`), não só pelo navegador.
- **Ctrl+K** busca nas mensagens já carregadas da conversa aberta (ignora acentos); "Carregar anteriores" traz mais histórico.
- **Menu > Configurações** (ou Ctrl+/) lista os atalhos de teclado e leva às notificações. Nada de dicas de atalho na tela do chat.
- Publique de novo o `database_rules.json` (novos nós `config` e `globalLast`, `settings/UID/mutes`, e a regra de `messages` atualizada).

## Ajustes de layout mobile e anexos (v12)
- Corrigido o cartão de arquivo/YouTube que vazava da bolha no celular; o nome do arquivo não aparece mais duplicado.
- Cartão do YouTube mostra o título do vídeo (via oEmbed público, sem chave).
- Imagens anexadas ganham prévia **opcional**: botão "Ver imagem" ou "Sempre ver de @usuário" (guardado no navegador). Suas próprias imagens aparecem direto.
- Arquivos podem ser encaminhados para DMs e para canais de mídia de qualquer grupo (nunca para o chat global). **Publique de novo o `database.rules.json`**: foi adicionado `privateMessages/ROOM/attachments` e o campo `attachment` nas mensagens privadas.
- Compactação geral no celular: botões, campos, abas, cartões, painel admin, perfil, configurações e login.
- Configurações do grupo: abas Geral, Membros e Arquivos. Convite e Canais foram para dentro de Geral.
- Perfil: edição direto na prévia (foto, cor do banner, status e bio).
- Cada categoria da lateral tem um ícone próprio no lugar da seta.
