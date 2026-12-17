import fs from 'node:fs';
import path from 'node:path';
import { BlobServiceClient } from '@azure/storage-blob';
import { DefaultAzureCredential } from '@azure/identity';
import { config } from '../config.js';

/**
 * Temporary file storage (requirements 19 and 29):
 *  staging  files from outside RCP (client uploads, worksheet attachments) until malware-scanned and approved
 *  shared   read-only, versioned copies of files shared with clients (clients have no SharePoint access)
 * Azure Blob Storage with the web app's managed identity; a local folder in development.
 */
export interface BlobStore {
  put(container: string, name: string, data: Buffer, contentType?: string): Promise<void>;
  get(container: string, name: string): Promise<Buffer>;
  del(container: string, name: string): Promise<void>;
  /** Blob index tags (Defender for Storage writes the scan result here). */
  tags(container: string, name: string): Promise<Record<string, string>>;
}

let svc: BlobServiceClient | null = null;
function service() {
  if (svc) return svc;
  svc = config.storage.connectionString
    ? BlobServiceClient.fromConnectionString(config.storage.connectionString)
    : new BlobServiceClient(config.storage.accountUrl, new DefaultAzureCredential({ managedIdentityClientId: config.storage.msiClientId }));
  return svc;
}
const ensured = new Set<string>();
async function container(name: string) {
  const c = service().getContainerClient(name);
  if (!ensured.has(name)) { await c.createIfNotExists(); ensured.add(name); }
  return c;
}

const azureStore: BlobStore = {
  async put(c, name, data, contentType) { await (await container(c)).getBlockBlobClient(name).uploadData(data, { blobHTTPHeaders: { blobContentType: contentType || 'application/octet-stream' } }); },
  async get(c, name) { return (await container(c)).getBlobClient(name).downloadToBuffer(); },
  async del(c, name) { await (await container(c)).getBlobClient(name).deleteIfExists(); },
  async tags(c, name) { return (await (await container(c)).getBlobClient(name).getTags()).tags; },
};

const safe = (c: string, name: string) => {
  const p = path.resolve(config.storage.localRoot, c, name);
  if (!p.startsWith(path.resolve(config.storage.localRoot))) throw new Error('Invalid blob name');
  return p;
};
const localStore: BlobStore = {
  async put(c, name, data) { const p = safe(c, name); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, data); },
  async get(c, name) { return fs.readFileSync(safe(c, name)); },
  async del(c, name) { fs.rmSync(safe(c, name), { force: true }); },
  async tags() { return {}; },
};

export const blobs: BlobStore = config.storage.kind === 'azure' ? azureStore : localStore;
