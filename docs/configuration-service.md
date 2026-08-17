# ConfigurationService in-hub

## Estado de implementación

UastasiPOS incorpora un `ConfigurationService` dentro del proceso del hub. La primera entrega utiliza una estrategia **SQLite-first y compatible**: la configuración revisionada se persiste en las mismas bases SQLite locales que ya usa `LocalPosStore`, mientras el estado operativo legacy continúa siendo la autoridad visible para no interrumpir la operación.

El modo por defecto es `shadow`. En este modo, `BusinessSettings` se sigue leyendo y aplicando por el camino existente, pero cada configuración inicial o cambio realizado por `business:configure` se valida, se versiona y se registra también en el dominio revisionado.

Como interruptor de emergencia, `UASTASI_CONFIG_WRITE_MODE=legacy` desactiva la sincronización revisionada de escrituras. El modo `legacy` no elimina las tablas ni las revisiones existentes; únicamente detiene nuevas publicaciones desde el camino legacy. La variable debe utilizarse solo para diagnóstico o rollback temporal.

## Componentes

| Componente | Responsabilidad |
|---|---|
| `server/pos/configuration.ts` | Tipos, registry de claves, validación, checksum, publicación y rollback |
| `server/pos/configurationRepository.ts` | Tablas SQLite, revisiones, namespaces y outbox |
| `server/pos/store.ts` | Inicialización, migración desde `BusinessSettings`, compatibilidad y auditoría |
| `server/pos/socketServer.ts` | Eventos `settings:changed`, consulta de snapshot e historial |
| `docs/configuration-service.md` | Operación y controles de la primera entrega |

## Tablas creadas

El servicio crea de forma idempotente las tablas `config_namespace`, `config_revision` y `config_outbox`. La migración no borra ni reescribe `pos_state.payload`.

La primera revisión de `business` se crea desde el estado actual del POS con actor `system`. Las publicaciones siguientes incrementan la revisión, mantienen checksum SHA-256, guardan motivo y actor, y conservan el historial.

## Eventos Socket.io

Los spokes autenticados reciben:

```text
settings:changed
```

El payload incluye tipo de evento, namespace, número de revisión, checksum y claves modificadas. El evento es una notificación; la fuente de verdad sigue siendo el snapshot que el hub expone en `pos:state` o la consulta administrativa.

Los handlers administrativos implementados son:

```text
configuration:get
configuration:history
```

Ambos requieren una sesión autenticada de administrador. El primero devuelve el snapshot activo de `business`; el segundo devuelve sus revisiones. Los secretos no forman parte del contrato actual.

## Compatibilidad con el flujo actual

El evento `business:configure` conserva su forma y validaciones actuales. Después de actualizar el estado legacy y persistirlo, el hub publica la misma configuración en el servicio revisionado. Si la publicación revisionada falla, la operación POS legacy no se invalida durante esta fase: se registra `CONFIGURATION_SHADOW_DIVERGENCE` y se conserva el estado operativo actual.

Esta política es intencional. Permite que la primera release observe divergencias en una instalación real sin convertir el nuevo dominio en una causa de interrupción.

## Política de rollback

Para volver temporalmente al camino legacy:

```text
UASTASI_CONFIG_WRITE_MODE=legacy
```

Después de cambiar la variable, se debe reiniciar el hub y verificar que las ventas, comandas, caja y restauración funcionan. El rollback funcional de una configuración revisionada debe realizarse mediante una nueva revisión que copie el contenido de la revisión objetivo; no se deben editar filas a mano.

## Próximos pasos antes de hacer al servicio autoridad única

La versión actual no convierte todavía al servicio revisionado en la única autoridad de lectura/escritura. Antes de activar esa política se requiere completar una fase separada con comparación prolongada, UI de diff/publish/rollback, snapshots fiscales para ventas, autorización de segundo administrador para claves sensibles, proveedor de secretos y pruebas de crash/restore en una instalación representativa.

También se mantiene deliberadamente separada la decisión de migrar todo el POS de SQLite a MySQL/Drizzle. No debe crearse una arquitectura híbrida en la que configuración y operaciones tengan autoridades transaccionales diferentes sin un proyecto específico de migración.
