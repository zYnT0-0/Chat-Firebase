# Chat anônimo (Firebase + Netlify)

Arquivos: `index.html` (login), `register.html`, `chat.html`, `profile.html`, `admin.html`, `dm.html` (redireciona),
`style.css`, `js/` (firebase.js, ui.js, chat.js), `database.rules.json`, `_redirects`.

## Configuração (uma vez)
1. **Firebase > Authentication > Sign-in method**: ative **E-mail/senha** (pode desativar o login Anônimo, não é mais usado).
2. **Firebase > Realtime Database > Regras**: cole o conteúdo de `database.rules.json` e clique em **Publicar**.
3. **Limpe os dados antigos** do Realtime Database (nós `users` e `usernames`). Eles têm o formato antigo (hash de senha).
   Quem já se registrou precisa criar a conta de novo.
4. Suba tudo no Netlify (a pasta inteira, incluindo `js/`).
5. Crie sua conta pelo site, copie seu UID (Meu perfil > UID) e crie no banco: `admins/SEU_UID = true`.
   (Só dá para criar admin pelo console do Firebase; as regras bloqueiam pelo site.)

## Como funciona
- O nome de usuário vira o e-mail `usuario@chat.local` só para o Firebase Auth. Nenhum e-mail é enviado.
- Ban, silenciar e apagar mensagens são impostos pelas **regras do banco**, não só pelo navegador.
- DMs só entre amigos e só os dois participantes conseguem ler.
