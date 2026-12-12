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
