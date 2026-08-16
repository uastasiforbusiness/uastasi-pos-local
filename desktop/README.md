# Aplicación de escritorio de caja

La aplicación de escritorio abre el POS en la computadora de caja y arranca el servidor local en la misma máquina. Los datos se guardan en el directorio de datos de la aplicación del usuario, no dentro de la carpeta de instalación.

## Desarrollo

Ejecuta `pnpm desktop:dev` para compilar la aplicación web y abrir la ventana de caja. La ventana usa el servidor local y las estaciones externas deben entrar con la IP local configurada en **Negocio y servidor**.

## Instalador de Windows

Ejecuta `pnpm desktop:pack:win` desde un entorno de compilación preparado para Windows. El instalador generado se guarda en `release/`. Antes de distribuirlo se debe probar en una computadora Windows limpia, incluyendo conexión desde una segunda estación en la misma red Wi-Fi.

## Operación en caja

Después de instalarla, abre **Uastasi POS Local** desde el menú Inicio. La aplicación inicia el servidor automáticamente y abre la caja. En el menú **Uastasi POS → Conectar estaciones en la red local** aparecerán las direcciones disponibles para meseros, cocina, bar y reparto; cada estación debe abrir una de esas direcciones desde el navegador dentro del mismo Wi-Fi o cableado.

Para que el servidor se inicie al encender la computadora de caja, selecciona **Uastasi POS → Iniciar al encender Windows**. Autoriza la aplicación en el firewall de Windows únicamente para redes privadas. La dirección de red debe reservarse en el router para que los dispositivos encuentren siempre el mismo servidor.

> La aplicación no requiere Internet durante la operación. Si el equipo no muestra una dirección LAN, revisa primero la conexión Wi-Fi o Ethernet antes de iniciar el turno.
