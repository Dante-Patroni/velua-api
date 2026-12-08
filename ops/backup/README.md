# Backup diario de la base de Velua

Servicio de Railway `velua-backup` (cron `17 6 * * *` = 03:17 hora argentina).

```
MySQL (red privada) --mysqldump--> gzip --> age (clave pública) --> Backblaze B2
usuario velua_backup                                              bucket velua-backups-rc2026
(solo lectura)                                                    (Object Lock 30 días)
```

- Los datos nunca quedan en disco sin cifrar.
- El servicio **no puede leer, listar ni borrar** backups: su clave de B2 solo tiene `writeFiles`.
- Para descifrar hace falta la clave privada `age`, que está **offline** (pendrive + papel), nunca en Railway ni en el repo.
- **El pendrive de las claves no se usa para otra cosa.** En particular, nunca como instalador: Rufus y herramientas parecidas formatean el dispositivo entero.

## Archivos

| Archivo                 | Para qué                                                                                             |
| ----------------------- | ---------------------------------------------------------------------------------------------------- |
| `Dockerfile`            | Imagen: mysqldump 9.7.2 + age 1.3.2 + rclone 1.75.2, fijadas por digest. Corre como usuario `mysql`. |
| `backup.sh`             | Hace el backup. `BACKUP_MODO=prueba` sube un texto sin datos personales.                             |
| `verificar-permisos.sh` | Comprueba que la clave de B2 no pueda listar ni leer.                                                |

## Variables en Railway (`velua-backup`)

| Variable                                       | Valor                                                                                  |
| ---------------------------------------------- | -------------------------------------------------------------------------------------- |
| `BACKUP_MODO`                                  | `real`                                                                                 |
| `AGE_RECIPIENT`                                | `age1uudq9d4su7dllhplc53fs7u67erzf2aejllu3ad29r8w8euf24gqedmw66` (desde el 08/12/2026) |
| `MYSQL_HOST` / `MYSQL_PORT` / `MYSQL_DATABASE` | `${{MySQL.MYSQLHOST}}` / `${{MySQL.MYSQLPORT}}` / `${{MySQL.MYSQLDATABASE}}`           |
| `MYSQL_BACKUP_USER`                            | `velua_backup`                                                                         |
| `MYSQL_BACKUP_PASSWORD`                        | secreto (solo en Railway)                                                              |
| `B2_ENDPOINT` / `B2_REGION` / `B2_BUCKET`      | `https://s3.us-east-005.backblazeb2.com` / `us-east-005` / `velua-backups-rc2026`      |
| `B2_KEY_ID` / `B2_APPLICATION_KEY`             | clave `velua-railway-backup-2026-11` (secreto; solo en Railway)                        |

Settings: Root Directory `/ops/backup`, rama `main`, Restart Policy `Never`, sin dominio público.

Para correr el backup fuera de horario (por ejemplo, en modo prueba después de un cambio), usar **Run now** en Railway: no hace falta tocar el cron.

## Claves `age`

| Pública (`AGE_RECIPIENT`) | Archivo en el pendrive         | Desde      | Estado                                                                              |
| ------------------------- | ------------------------------ | ---------- | ----------------------------------------------------------------------------------- |
| `…edmw66`                 | `velua-backup-2026-12.key.txt` | 08/12/2026 | **En uso**                                                                          |
| `…cljx9`                  | `velua-backup.key.txt`         | 15/10/2026 | Solo para backups hasta el 08/12/2026. **Destruir el 09/01/2027** (archivo y papel) |

Para restaurar un backup, usar la clave que corresponde a su fecha. Si no se sabe cuál, probar con la vigente: con la otra, `age` responde `no identity matched any of the recipients` sin escribir nada.

## Cómo restaurar (Windows + Docker)

La imagen local se arma desde el repo: `docker build -t velua-backup:local ops/backup`.

1. Descargar el backup desde la web de Backblaze (Buckets → `velua-backups-rc2026` → Cargar/descargar → `mysql/`).
   El navegador puede agregarle el prefijo `mysql_` al nombre.
2. Verificar el hash contra el log del servicio (`cifrado OK: ... sha256 ...`):
   ```powershell
   (Get-FileHash "$HOME\velua-backup-salida\ARCHIVO.sql.gz.age" -Algorithm SHA256).Hash
   ```
3. Levantar un MySQL 9.7.2 separado (nunca restaurar encima de producción para "probar"):
   ```powershell
   docker network create velua-backup-test
   docker run -d --name mysql-test --network velua-backup-test -e MYSQL_ROOT_PASSWORD=solo-local-123 -p 127.0.0.1:3307:3306 mysql:9.7.2
   docker exec mysql-test mysql -uroot -psolo-local-123 -e "CREATE DATABASE restaurada CHARACTER SET utf8mb4;"
   ```
4. Descifrar y restaurar. La clave privada entra por stdin (Docker no ve el pendrive) y solo queda en memoria. Elegir el archivo de clave según la tabla «Claves `age`»:
   ```powershell
   Get-Content E:\velua-backup-2026-12.key.txt | docker run --rm -i --network velua-backup-test -v "$HOME\velua-backup-salida:/salida:ro" --entrypoint bash velua-backup:local -c "set -euo pipefail; age -d -i <(tr -d '\r\000\376\377' | grep '^AGE-SECRET-KEY-1') /salida/ARCHIVO.sql.gz.age | gzip -d | mysql -h mysql-test -uroot -psolo-local-123 --default-character-set=utf8mb4 restaurada && echo RESTAURADO_OK"
   ```
5. Verificar con conteos exactos (`COUNT(*)`, no `TABLE_ROWS`), sin navegar datos de clientes.
6. **Borrar** la base restaurada, el archivo descargado y lo que dejó Docker:
   ```powershell
   docker rm -f mysql-test
   docker network rm velua-backup-test
   docker volume ls -q -f dangling=true
   ```
   El último comando lista los volúmenes huérfanos: el contenedor de MySQL deja uno con la base restaurada adentro. Revisar que sean de esta prueba y borrarlos con `docker volume rm <nombre>`. El 05/12 aparecieron dos de restauraciones anteriores, con datos de producción.

## Verificar un backup sin restaurarlo

Comprueba que un backup se descifra y que el `gzip` está entero, sin escribir datos en el disco. Sirve después de rotar la clave y como control rápido entre restauraciones:

```powershell
$f = "$HOME\velua-backup-salida\ARCHIVO.sql.gz.age"
(Get-FileHash $f -Algorithm SHA256).Hash.ToLower() -ceq '<sha256 del log>'
Get-Content E:\velua-backup-2026-12.key.txt | docker run --rm -i -v "$HOME\velua-backup-salida:/salida:ro" --entrypoint bash velua-backup:local -c "set -euo pipefail; clave=`$(tr -d '\r\000\376\377' | grep '^AGE-SECRET-KEY-1'); age -d -i <(printf '%s\n' `"`$clave`") /salida/$(Split-Path $f -Leaf) | gzip -t && echo DESCIFRADO_OK"
```

Acá `age -d` es el primer eslabón del pipe, así que la forma de la restauración (`-i <(...)` directo) también funcionaría; leer la clave en una variable es lo mismo que en «Probar el par», donde sí hace falta. Después de verificar, borrar el archivo descargado.

En una emergencia real: restaurar al costado, verificar, y recién después apuntar la API a la base restaurada.

## Controles periódicos

- **Mensual:** prueba de restauración completa (pasos 1 a 6) del backup más reciente.
- **Mensual:** `verificar-permisos.sh` y revisar `b2 key list` (no debe haber claves desconocidas).
- **Semanal:** en Backblaze, la cantidad de archivos en `mysql/` crece de a uno por día y los tamaños son parecidos.

## Rotar credenciales

- **MySQL:** `ALTER USER 'velua_backup'@'%' IDENTIFIED BY RANDOM PASSWORD;` → pegar en `MYSQL_BACKUP_PASSWORD`.
- **B2:** crear una clave nueva con la CLI (`b2 key create --bucket velua-backups-rc2026 <nombre> writeFiles`), cargarla en Railway, correr **Run now** con `BACKUP_MODO=prueba`, verificar `fin OK` y volver a `real`. Recién después borrar la vieja (`b2 key delete <keyID>`). La clave maestra se regenera al terminar.
- **age:** se hizo el 08/12/2026. Procedimiento:
  1. **Generar** el par en un contenedor efímero, con la misma imagen de Go del `Dockerfile` (la imagen de backup trae `age` pero no `age-keygen`). La privada va por stdout al pendrive y la pública sale por stderr y queda en pantalla. **`--log-driver none` es obligatorio:** sin él, Docker guarda la salida del contenedor con su driver de log aunque corra en primer plano (en la máquina de Dante es `local`, verificado con `docker info --format '{{.LoggingDriver}}'`; el de fábrica es `json-file`; los dos escriben en disco), y con `--rm` ese log se borra solo de forma lógica: los bloques pueden quedar en el disco virtual de WSL2. La clave del 08/12/2026 se generó sin esta opción (hallazgo del mentor en el #109).
     ```powershell
     docker run --rm --log-driver none golang:1.27.2-alpine@sha256:f92b6ef800e499660581efdabdf25d9d817a9d124eaf900924f0504e7e27e12d sh -c "CGO_ENABLED=0 go install -trimpath filippo.io/age/cmd/age-keygen@v1.3.2 2>/dev/null && /go/bin/age-keygen" | Set-Content -Encoding ascii -Path E:\velua-backup-AAAA-MM.key.txt
     ```
  2. **Verificar el archivo** sin mostrar la privada: la línea `# public key:` es igual (`-ceq`) a la que salió en pantalla, y la línea `AGE-SECRET-KEY-1…` mide 74 caracteres.
  3. **Probar el par** con un texto sin datos:
     ```powershell
     $pub = 'age1…'
     Get-Content E:\velua-backup-AAAA-MM.key.txt | docker run --rm -i --entrypoint bash velua-backup:local -c "set -euo pipefail; clave=`$(tr -d '\r\000\376\377' | grep '^AGE-SECRET-KEY-1'); echo prueba | age -r $pub | age -d -i <(printf '%s\n' `"`$clave`")"
     ```
     La clave se lee **antes** del pipe, en una variable de bash: acá `age -d` es el segundo eslabón, y un `<(...)` en ese lugar leería su entrada (el texto cifrado), no la clave. La clave entra por la entrada estándar, que Docker no guarda en el log.
  4. **Producción:** `AGE_RECIPIENT` nuevo y `BACKUP_MODO=prueba` en Railway → **Run now** → bajar el archivo de `prueba/`, comparar el sha256 con el log y descifrarlo con la privada nueva (como en «Verificar un backup», sin `gzip -t`). Volver a `BACKUP_MODO=real` y **mirar los valores** en Railway.
  5. **Papel:** copiar la privada en grupos de 5 numerados, con el cero cruzado (el alfabeto tiene `q` y `0`). Verificar sin mostrarla:
     ```powershell
     $papel = Read-Host -AsSecureString 'Clave del papel'
     $texto = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($papel))
     $real = (Get-Content E:\velua-backup-AAAA-MM.key.txt | Select-String '^AGE-SECRET-KEY-1').Line
     "papel: $($texto.Length) / pendrive: $($real.Length) / iguales: $($texto -ceq $real)"
     Remove-Variable papel, texto, real
     ```
     Destruir los borradores y cerrar la ventana de PowerShell. Guardar el papel lejos del pendrive.
  6. **Al día siguiente:** verificar el primer backup real con la clave nueva («Verificar un backup sin restaurarlo»).
  7. **A los 31 días** del último backup cifrado con la clave vieja: destruir su archivo y su papel, y actualizar la tabla «Claves `age`».
