/**
 * HTTPS local opcional (F3-07).
 *
 * Genera un certificado autofirmado con SAN (`localhost`, `127.0.0.1`, `::1` y
 * las IPv4 LAN detectadas) sin dependencias externas, abre Express por TLS en
 * el puerto configurado y cae a HTTP con advertencia si algo falla. El
 * certificado no es de una CA pública: los navegadores deben aceptar la
 * excepción o confiar en él; Electron acepta solo errores de certificado
 * internos/localhost.
 */

import { createHash, generateKeyPairSync, sign, X509Certificate } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, type Server as HttpServer } from "node:http";
import { createServer as createHttpsServer, type Server as HttpsServer } from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { Express } from "express";
import type { SqliteDb } from "../db/sqlite";
import { getSetting } from "../modules/configuracion/service";
import { findAvailablePort } from "./ports";

export type HttpsRuntimeConfig = { enabled: boolean; port: number };

export function readHttpsSettings(db: SqliteDb): HttpsRuntimeConfig {
  try {
    const enabled = getSetting(db, "https.enabled")?.value;
    const port = getSetting(db, "https.port")?.value;
    return {
      enabled: enabled === true,
      port: typeof port === "number" && Number.isInteger(port) && port >= 1 && port <= 65535 ? port : 3443,
    };
  } catch {
    return { enabled: false, port: 3443 };
  }
}

export function resolveCertificateDirectory(dbPath: string): string {
  return path.join(path.dirname(dbPath), "certs");
}

export function collectLocalNetworkIps(): string[] {
  const ips = new Set<string>(["127.0.0.1", "::1"]);
  for (const addresses of Object.values(os.networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (address.family === "IPv4" && !address.internal) ips.add(address.address);
    }
  }
  return Array.from(ips);
}

/* -------------------------------------------------------------------------- */
/* ASN.1 DER mínimo para X.509 v3 autofirmado                                 */
/* -------------------------------------------------------------------------- */

function derLength(length: number): Buffer {
  if (length < 0x80) return Buffer.from([length]);
  if (length < 0x100) return Buffer.from([0x81, length]);
  if (length < 0x10000) return Buffer.from([0x82, (length >> 8) & 0xff, length & 0xff]);
  return Buffer.from([0x83, (length >> 16) & 0xff, (length >> 8) & 0xff, length & 0xff]);
}

function tlv(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derLength(content.length), content]);
}

function derSequence(...parts: Buffer[]): Buffer {
  return tlv(0x30, Buffer.concat(parts));
}

function derSet(...parts: Buffer[]): Buffer {
  return tlv(0x31, Buffer.concat(parts));
}

function derOid(dotted: string): Buffer {
  const parts = dotted.split(".").map((part) => Number(part));
  const bytes: number[] = [40 * parts[0] + parts[1]];
  for (const value of parts.slice(2)) {
    let current = value;
    const encoded: number[] = [];
    do {
      encoded.unshift(current & 0x7f);
      current >>= 7;
    } while (current > 0);
    for (let i = 0; i < encoded.length - 1; i++) encoded[i] |= 0x80;
    bytes.push(...encoded);
  }
  return tlv(0x06, Buffer.from(bytes));
}

function derInteger(value: Buffer): Buffer {
  const body = value[0] & 0x80 ? Buffer.concat([Buffer.from([0]), value]) : value;
  return tlv(0x02, body);
}

function derBoolean(value: boolean): Buffer {
  return tlv(0x01, Buffer.from([value ? 0xff : 0x00]));
}

function derUtf8(value: string): Buffer {
  return tlv(0x0c, Buffer.from(value, "utf8"));
}

function derOctetString(value: Buffer): Buffer {
  return tlv(0x04, value);
}

function derBitString(value: Buffer, unusedBits = 0): Buffer {
  return tlv(0x03, Buffer.concat([Buffer.from([unusedBits]), value]));
}

function derUtcTime(date: Date): Buffer {
  const pad = (n: number) => String(n).padStart(2, "0");
  const text =
    pad(date.getUTCFullYear() % 100) +
    pad(date.getUTCMonth() + 1) +
    pad(date.getUTCDate()) +
    pad(date.getUTCHours()) +
    pad(date.getUTCMinutes()) +
    pad(date.getUTCSeconds()) +
    "Z";
  return tlv(0x17, Buffer.from(text, "ascii"));
}

function derExplicit(tagNumber: number, content: Buffer): Buffer {
  return tlv(0xa0 + tagNumber, content);
}

function nameDer(commonName: string): Buffer {
  const cn = derSet(derSequence(derOid("2.5.4.3"), derUtf8(commonName)));
  const org = derSet(derSequence(derOid("2.5.4.10"), derUtf8("Uastasi POS Local")));
  return derSequence(cn, org);
}

function ipv4ToBuffer(ip: string): Buffer {
  return Buffer.from(ip.split(".").map((part) => Number(part)));
}

function ipv6ToBuffer(ip: string): Buffer {
  const normalized = ip.toLowerCase();
  if (normalized === "::1") return Buffer.from([...new Array(15).fill(0), 1]);
  if (normalized === "::") return Buffer.alloc(16);
  const [left, right] = normalized.split("::");
  const leftParts = left ? left.split(":").filter(Boolean) : [];
  const rightParts = right ? right.split(":").filter(Boolean) : [];
  const missing = 8 - leftParts.length - rightParts.length;
  const groups = [
    ...leftParts,
    ...new Array(Math.max(0, missing)).fill("0"),
    ...rightParts,
  ];
  const buffer = Buffer.alloc(16);
  groups.slice(0, 8).forEach((group, index) => {
    const value = parseInt(group, 16) || 0;
    buffer.writeUInt16BE(value, index * 2);
  });
  return buffer;
}

function ipToGeneralName(ip: string): Buffer {
  const family = net.isIP(ip);
  if (family === 4) return tlv(0x87, ipv4ToBuffer(ip));
  if (family === 6) return tlv(0x87, ipv6ToBuffer(ip));
  throw new Error(`IP inválida para SAN: ${ip}`);
}

const SHA256_RSA_ALGORITHM = derSequence(
  derOid("1.2.840.113549.1.1.11"),
  tlv(0x05, Buffer.alloc(0)),
);

export type CertificateMaterial = {
  certPem: string;
  keyPem: string;
  certPath: string;
  keyPath: string;
  created: boolean;
  dnsNames: string[];
  ips: string[];
};

type CertificateMeta = { dnsNames: string[]; ips: string[] };

function normalizeDnsNames(dnsNames: string[] | undefined): string[] {
  return Array.from(
    new Set(["localhost", ...(dnsNames ?? [])].map((name) => name.trim().toLowerCase()).filter(Boolean)),
  );
}

function normalizeIps(ips: string[] | undefined): string[] {
  return Array.from(new Set((ips ?? collectLocalNetworkIps()).map((ip) => ip.trim()).filter(Boolean)));
}

/** Crea un certificado X.509 v3 autofirmado con SAN; devuelve PEM de cert y llave. */
export function generateSelfSignedCertificate(options: {
  dnsNames?: string[];
  ips?: string[];
  now?: Date;
} = {}): { certPem: string; keyPem: string; dnsNames: string[]; ips: string[] } {
  const dnsNames = normalizeDnsNames(options.dnsNames);
  const ips = normalizeIps(options.ips);
  const now = options.now ?? new Date();
  const notBefore = new Date(now.getTime() - 5 * 60_000);
  const notAfter = new Date(now.getTime() + 365 * 24 * 60 * 60_000);

  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const publicKeyDer = publicKey.export({ type: "spki", format: "der" }) as Buffer;
  const serialSeed = createHash("sha256")
    .update(dnsNames.join(",") + "|" + ips.join(",") + "|" + now.toISOString())
    .digest()
    .subarray(0, 16);

  const sanEntries = [
    ...dnsNames.map((name) => tlv(0x82, Buffer.from(name, "ascii"))),
    ...ips.map(ipToGeneralName),
  ];
  const extensions = derSequence(
    // Subject Alternative Name (DNS + IP)
    derSequence(derOid("2.5.29.17"), derOctetString(derSequence(...sanEntries))),
    // Basic Constraints CA=TRUE (certificado raíz autofirmado de confianza local)
    derSequence(derOid("2.5.29.19"), derBoolean(true), derOctetString(derSequence(derBoolean(true)))),
    // Key Usage: digitalSignature, keyEncipherment, keyCertSign
    derSequence(derOid("2.5.29.15"), derBoolean(true), derOctetString(derBitString(Buffer.from([0xa4]), 2))),
    // Extended Key Usage: serverAuth
    derSequence(
      derOid("2.5.29.37"),
      derOctetString(derSequence(derOid("1.3.6.1.5.5.7.3.1"))),
    ),
  );

  const subjectName = nameDer(dnsNames[0] ?? "localhost");
  const tbsCertificate = derSequence(
    derExplicit(0, derInteger(Buffer.from([2]))),
    derInteger(serialSeed),
    SHA256_RSA_ALGORITHM,
    subjectName,
    derSequence(derUtcTime(notBefore), derUtcTime(notAfter)),
    subjectName,
    publicKeyDer,
    derExplicit(3, extensions),
  );

  const signature = sign("sha256", tbsCertificate, privateKey);
  const certificateDer = derSequence(
    tbsCertificate,
    SHA256_RSA_ALGORITHM,
    derBitString(signature),
  );
  const certPem = `-----BEGIN CERTIFICATE-----\n${certificateDer
    .toString("base64")
    .match(/.{1,64}/g)!
    .join("\n")}\n-----END CERTIFICATE-----\n`;
  const keyPem = privateKey.export({ type: "pkcs8", format: "pem" }) as string;
  return { certPem, keyPem, dnsNames, ips };
}

function metaMatches(meta: CertificateMeta | null, dnsNames: string[], ips: string[]): boolean {
  if (!meta) return false;
  const sameSet = (a: string[], b: string[]) =>
    a.length === b.length && [...a].sort().join("|") === [...b].sort().join("|");
  return sameSet(meta.dnsNames, dnsNames) && sameSet(meta.ips, ips);
}

/**
 * Asegura el certificado local en `certDir`. Reutiliza cert/llave si el
 * conjunto de SAN coincide; lo regenera si cambiar las IPs LAN o forzar.
 */
export function ensureLocalCertificate(options: {
  certDir: string;
  dnsNames?: string[];
  ips?: string[];
  force?: boolean;
  now?: Date;
}): CertificateMaterial {
  const dnsNames = normalizeDnsNames(options.dnsNames);
  const ips = normalizeIps(options.ips);
  const certPath = path.join(options.certDir, "local-https.crt");
  const keyPath = path.join(options.certDir, "local-https.key");
  const metaPath = path.join(options.certDir, "local-https.json");

  if (!options.force && existsSync(certPath) && existsSync(keyPath)) {
    try {
      const certPem = readFileSync(certPath, "utf8");
      const keyPem = readFileSync(keyPath, "utf8");
      const meta = existsSync(metaPath)
        ? (JSON.parse(readFileSync(metaPath, "utf8")) as CertificateMeta)
        : null;
      // Verifica que el archivo sea un certificado válido antes de reutilizarlo.
      new X509Certificate(certPem);
      if (metaMatches(meta, dnsNames, ips) && keyPem.includes("PRIVATE KEY")) {
        return { certPem, keyPem, certPath, keyPath, created: false, dnsNames, ips };
      }
    } catch {
      // Certificado corrupto o metadatos ilegibles: se regenera abajo.
    }
  }

  mkdirSync(options.certDir, { recursive: true });
  const generated = generateSelfSignedCertificate({ dnsNames, ips, now: options.now });
  const writeAtomic = (target: string, contents: string, mode: number) => {
    const temp = `${target}.tmp-${process.pid}`;
    writeFileSync(temp, contents, { mode });
    renameSync(temp, target);
    try {
      chmodSync(target, mode);
    } catch {
      // Windows no aplica permisos POSIX; el archivo queda en userData.
    }
  };
  writeAtomic(keyPath, generated.keyPem, 0o600);
  writeAtomic(certPath, generated.certPem, 0o644);
  writeAtomic(
    metaPath,
    JSON.stringify({ dnsNames: generated.dnsNames, ips: generated.ips }, null, 2),
    0o644,
  );
  return {
    certPem: generated.certPem,
    keyPem: generated.keyPem,
    certPath,
    keyPath,
    created: true,
    dnsNames: generated.dnsNames,
    ips: generated.ips,
  };
}

/* -------------------------------------------------------------------------- */
/* Transporte HTTP/HTTPS con fallback                                         */
/* -------------------------------------------------------------------------- */

export type TransportServer = HttpServer | HttpsServer;

export type TransportRuntime = {
  server: TransportServer;
  port: number;
  protocol: "http" | "https";
  fallbackReason: string | null;
  certificate: CertificateMaterial | null;
};

function listenServer(server: TransportServer, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (error: NodeJS.ErrnoException) => {
      server.off("listening", onListening);
      if (error.code === "EADDRINUSE") {
        reject(
          new Error(
            `El puerto ${port} está ocupado (EADDRINUSE). Cierra la otra instancia de Uastasi POS ` +
              `o el programa que usa el puerto antes de arrancar.`,
          ),
        );
      } else {
        reject(error);
      }
    };
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port);
  });
}

/**
 * Abre Express en HTTPS si está habilitado; ante cualquier fallo de
 * certificado/puerto cae a HTTP con advertencia, sin bloquear el arranque.
 */
export async function bindLocalTransport(
  app: Express,
  options: {
    https: HttpsRuntimeConfig;
    httpPort: number;
    strictPort: boolean;
    certDir: string;
    ips?: string[];
    warn?: (message: string) => void;
  },
): Promise<TransportRuntime> {
  const warn = options.warn ?? ((message: string) => console.warn(message));
  let fallbackReason: string | null = null;

  if (options.https.enabled) {
    try {
      const certificate = ensureLocalCertificate({
        certDir: options.certDir,
        ips: options.ips,
      });
      const port = await findAvailablePort(options.https.port, { strict: options.strictPort });
      const server = createHttpsServer(
        { key: certificate.keyPem, cert: certificate.certPem },
        app,
      );
      try {
        await listenServer(server, port);
        return { server, port, protocol: "https", fallbackReason: null, certificate };
      } catch (error) {
        try {
          server.close();
        } catch {
          // El servidor HTTPS nunca llegó a escuchar.
        }
        throw error;
      }
    } catch (error) {
      fallbackReason = error instanceof Error ? error.message : String(error);
      warn(
        `[HTTPS] No se pudo iniciar HTTPS local (${fallbackReason}). ` +
          `Se continúa en HTTP sin bloquear el arranque.`,
      );
    }
  }

  const port = await findAvailablePort(options.httpPort, { strict: options.strictPort });
  const server = createHttpServer(app);
  await listenServer(server, port);
  if (fallbackReason) {
    warn(`[HTTPS] Fallback activo: servidor HTTP en el puerto ${port}.`);
  }
  return { server, port, protocol: "http", fallbackReason, certificate: null };
}
