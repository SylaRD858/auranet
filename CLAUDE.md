# Reglas del proyecto (para Claude)

Sistema de gestión para ISP/WISP de Eucar Alvarez (República Dominicana). Responde siempre en **español**, en palabras sencillas.

## Cómo se publica
- Se trabaja **directo en `main`**. El servidor (Oracle Cloud Always Free) se actualiza solo desde `main` cada ~5 minutos (git pull, `npm ci` si cambia el lockfile, reinicio).
- Al terminar, di la **versión** (hash corto del commit) que debe salir en el pie de página.
- Commit:
  ```
  git -c user.name="Eucar Alvarez" -c user.email="SylaRD858@users.noreply.github.com" commit -m "..."
  git push origin main
  ```

## Stack
Node 22 (node:sqlite), Express 5, EJS, iconos con `icono()` (lucide-static), Leaflet. Multiempresa: `db` es un proxy a la base de la empresa actual (`empresaActual()`, `conEmpresa`, `paraCadaEmpresa`); las claves de config `saas_`/`vapid_` viven solo en la principal.

## Pruebas
- Rápidas: `node --disable-warning=ExperimentalWarning --test test/<nombre>.test.js`
- Servidor de prueba: `DATA_DIR=/tmp/x DB_PATH=/tmp/x/auranet.db PORT=3997 node src/server.js` (usuario `admin`, clave `admin123` en una base nueva).
- En cambios pequeños, solo pruebas rápidas. Revisión en navegador (Playwright, pantalla de celular 390 px) solo para lo que se ve: mapa, caja de fibra, alarmas, pantallas nuevas.
- Antes de subir, comprueba que el servidor arranca (`node --check src/*.js` no basta: un nombre repetido lo tumba).

## Reglas que no se rompen
- **Solo servicios gratis** (hosting, IA, correo).
- **Nunca** poner datos reales ni claves en el código o el repo (cuentas de banco, RNC, contraseñas, teléfonos). El usuario los pone en Configuración.
- Claude **no escribe contraseñas**; el usuario inicia sesión él mismo.
- Preguntar antes de abrir puertos, cambiar seguridad o configurar routers. Respetar el modo simulación de los routers.
- En pantalla **nunca "AuraNet"**: al programa se le dice "el sistema" y a la empresa por su nombre (`cfg.nombre_empresa`). Excepción: los comentarios que el sistema pone en el MikroTik ("AuraNet C0012", "AuraNet corte"…) no se cambian, los usa para reconocer sus reglas.
- Confirmaciones con botones Sí/No propios, nunca `confirm()` del navegador.
- Nada de importar en bloque desde WispHub ni mencionarlo en pantalla.
- La IA de WhatsApp viene apagada por defecto.
- Archivos que suba el usuario (configs de ONU, etc.) traen secretos: solo para analizar, nunca al repo.
- Sin acceso directo al servidor de producción: solo por Oracle Cloud Shell y con permiso del usuario.

## Ayuda
Cada función nueva lleva su artículo en `ayuda/*.md` (con encabezado titulo/resumen/grupo/para/rutas).
