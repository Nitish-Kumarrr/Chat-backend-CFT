**CFT-Chat-Backend**
Module	Method	Endpoint
Auth	POST	/api/auth/register
Auth	POST	/api/auth/login
Auth	POST	/api/auth/refresh
Auth	POST	/api/auth/logout
Auth	POST	/api/auth/logout-all
Users	GET	/api/users/me
Users	GET	/api/users/:id
Users	PATCH	/api/users/me
Users	GET	/api/users?search=...
Chats	POST	/api/chats
Chats	GET	/api/users/:userId/chats
Messages	POST	/api/chats/:chatId/messages
Messages	GET	/api/chats/:chatId/messages
Messages	PATCH	/api/chats/:chatId/messages/:messageId
Messages	DELETE	/api/chats/:chatId/messages/:messageId
Read receipts	POST	/api/chats/:chatId/messages/:messageId/read
Read receipts	GET	/api/chats/:chatId/messages/:messageId/read-receipts
Last seen	POST	/api/chats/:chatId/lastseen
Last seen	GET	/api/chats/:chatId/lastseen
