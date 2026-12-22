const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER_MIME = 'application/vnd.google-apps.folder';

export class DriveAuthError extends Error {
  status: number;
  constructor(message: string, status = 401) {
    super(message);
    this.status = status;
  }
}

export interface DriveStorageQuota {
  email: string;
  displayName: string;
  usageBytes: number;
  limitBytes: number | null; // null for unlimited Workspace accounts
  usageInDriveBytes: number;
}

export interface DriveFileItem {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  modifiedTime: string;
  appProperties?: Record<string, string>;
}

export interface DriveFolderSet {
  rootFolderId: string;
  userFolderId: string;
  backupsFolderId: string;
  documentsFolderId: string;
  folderPathLabel: string;
}

function escapeDriveQuery(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

async function driveFetch(
  accessToken: string,
  url: string,
  init: RequestInit = {},
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${accessToken}`);
  const res = await fetch(url, { ...init, headers });
  if (res.status === 401) {
    throw new DriveAuthError('Your Google Drive session expired. Please reconnect Google Drive.', 401);
  }
  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    const apiMsg = errBody?.error?.message;
    throw new Error(
      typeof apiMsg === 'string' && apiMsg.trim()
        ? apiMsg
        : `Google Drive request failed (${res.status}).`,
    );
  }
  return res;
}

export async function getDriveStorageQuota(accessToken: string): Promise<DriveStorageQuota> {
  const res = await driveFetch(
    accessToken,
    `${DRIVE_API}/about?fields=user(emailAddress,displayName),storageQuota(limit,usage,usageInDrive)`,
  );
  const data = (await res.json()) as {
    user?: { emailAddress?: string; displayName?: string };
    storageQuota?: { limit?: string; usage?: string; usageInDrive?: string };
  };
  const limitNum = data.storageQuota?.limit ? Number(data.storageQuota.limit) : null;
  return {
    email: data.user?.emailAddress || '',
    displayName: data.user?.displayName || '',
    usageBytes: Number(data.storageQuota?.usage || 0),
    limitBytes: limitNum !== null && Number.isFinite(limitNum) && limitNum > 0 ? limitNum : null,
    usageInDriveBytes: Number(data.storageQuota?.usageInDrive || 0),
  };
}

async function findOrCreateFolder(
  accessToken: string,
  name: string,
  parentId?: string,
): Promise<string> {
  const safeName = escapeDriveQuery(name);
  const clauses = [
    `mimeType = '${FOLDER_MIME}'`,
    `name = '${safeName}'`,
    'trashed = false',
  ];
  if (parentId) {
    clauses.push(`'${escapeDriveQuery(parentId)}' in parents`);
  }
  const q = encodeURIComponent(clauses.join(' and '));
  const searchRes = await driveFetch(
    accessToken,
    `${DRIVE_API}/files?q=${q}&fields=files(id,name)&pageSize=5`,
  );
  const searchData = (await searchRes.json()) as { files?: Array<{ id: string; name: string }> };
  if (searchData.files && searchData.files.length > 0) {
    return searchData.files[0].id;
  }

  const createRes = await driveFetch(accessToken, `${DRIVE_API}/files?fields=id`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name,
      mimeType: FOLDER_MIME,
      ...(parentId ? { parents: [parentId] } : {}),
    }),
  });
  const created = (await createRes.json()) as { id: string };
  return created.id;
}

export async function getOrCreateUserDriveFolders(
  accessToken: string,
  username: string,
): Promise<DriveFolderSet> {
  const cleanUser = username.trim().toLowerCase().replace(/[^a-z0-9._-]/g, '_') || 'default';
  const rootFolderId = await findOrCreateFolder(accessToken, 'FinLedger Private');
  const userFolderId = await findOrCreateFolder(accessToken, `@${cleanUser}`, rootFolderId);
  const backupsFolderId = await findOrCreateFolder(accessToken, 'backups', userFolderId);
  const documentsFolderId = await findOrCreateFolder(accessToken, 'documents', userFolderId);

  return {
    rootFolderId,
    userFolderId,
    backupsFolderId,
    documentsFolderId,
    folderPathLabel: `My Drive / FinLedger Private / @${cleanUser}`,
  };
}

export async function listUserDriveWorkspaces(accessToken: string): Promise<string[]> {
  const rootQ = encodeURIComponent(
    `mimeType = '${FOLDER_MIME}' and name = 'FinLedger Private' and trashed = false`,
  );
  const rootRes = await driveFetch(
    accessToken,
    `${DRIVE_API}/files?q=${rootQ}&fields=files(id,name)&pageSize=5`,
  );
  const rootData = (await rootRes.json()) as { files?: Array<{ id: string; name: string }> };
  const rootFolder = rootData.files?.[0];
  if (!rootFolder) return [];

  const childrenQ = encodeURIComponent(
    `'${escapeDriveQuery(rootFolder.id)}' in parents and mimeType = '${FOLDER_MIME}' and trashed = false`,
  );
  const childRes = await driveFetch(
    accessToken,
    `${DRIVE_API}/files?q=${childrenQ}&orderBy=name&fields=files(id,name)&pageSize=100`,
  );
  const childData = (await childRes.json()) as { files?: Array<{ id: string; name: string }> };
  const workspaces = (childData.files || [])
    .map((f) => f.name.trim())
    .filter((name) => name.startsWith('@') && name.length > 1)
    .map((name) => name.slice(1).toLowerCase());
  return Array.from(new Set(workspaces)).sort();
}

export async function listDriveFilesInFolder(
  accessToken: string,
  folderId: string,
): Promise<DriveFileItem[]> {
  const q = encodeURIComponent(`'${escapeDriveQuery(folderId)}' in parents and trashed = false`);
  const res = await driveFetch(
    accessToken,
    `${DRIVE_API}/files?q=${q}&orderBy=modifiedTime%20desc&pageSize=100&fields=files(id,name,mimeType,size,modifiedTime,appProperties)`,
  );
  const data = (await res.json()) as {
    files?: Array<{
      id: string;
      name: string;
      mimeType: string;
      size?: string;
      modifiedTime?: string;
      appProperties?: Record<string, string>;
    }>;
  };
  return (data.files || []).map((f) => ({
    id: f.id,
    name: f.name,
    mimeType: f.mimeType,
    sizeBytes: Number(f.size || 0),
    modifiedTime: f.modifiedTime || '',
    appProperties: f.appProperties,
  }));
}

async function uploadMultipartFile(
  accessToken: string,
  metadata: Record<string, unknown>,
  blob: Blob,
  mimeType: string,
): Promise<DriveFileItem> {
  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
  form.append('file', blob);

  const res = await driveFetch(
    accessToken,
    `${DRIVE_UPLOAD_API}/files?uploadType=multipart&fields=id,name,mimeType,size,modifiedTime,appProperties`,
    {
      method: 'POST',
      body: form,
    },
  );
  const created = (await res.json()) as {
    id: string;
    name: string;
    mimeType?: string;
    size?: string;
    modifiedTime?: string;
    appProperties?: Record<string, string>;
  };
  return {
    id: created.id,
    name: created.name,
    mimeType: created.mimeType || mimeType,
    sizeBytes: Number(created.size || blob.size),
    modifiedTime: created.modifiedTime || new Date().toISOString(),
    appProperties: created.appProperties,
  };
}

export async function uploadBackupToDrive(
  accessToken: string,
  folders: DriveFolderSet,
  username: string,
  backupData: unknown,
): Promise<DriveFileItem> {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const safeUser = username.replace(/[^a-zA-Z0-9._-]/g, '_');
  const filename = `finledger-backup-${safeUser}-${stamp}.json`;
  const jsonBlob = new Blob([JSON.stringify(backupData, null, 2)], { type: 'application/json' });

  return uploadMultipartFile(
    accessToken,
    {
      name: filename,
      parents: [folders.backupsFolderId],
      mimeType: 'application/json',
      appProperties: {
        finledgerType: 'backup',
        finledgerUser: safeUser,
      },
    },
    jsonBlob,
    'application/json',
  );
}

export async function uploadDocumentToDrive(
  accessToken: string,
  folders: DriveFolderSet,
  blob: Blob,
  params: {
    filename: string;
    mimeType: string;
    localDocId: number;
    customerName: string;
    accountNumber: string;
    docType: string;
  },
): Promise<DriveFileItem> {
  const safeName = `${params.accountNumber}_${params.filename}`.replace(/[\\/:*?"<>|]/g, '_').slice(0, 180);
  return uploadMultipartFile(
    accessToken,
    {
      name: safeName,
      parents: [folders.documentsFolderId],
      mimeType: params.mimeType || 'application/octet-stream',
      appProperties: {
        finledgerType: 'document',
        localDocId: String(params.localDocId),
        customerName: params.customerName.slice(0, 60),
        accountNumber: params.accountNumber.slice(0, 40),
        docType: params.docType.slice(0, 30),
      },
    },
    blob,
    params.mimeType || 'application/octet-stream',
  );
}

export async function downloadDriveFileBlob(
  accessToken: string,
  fileId: string,
): Promise<Blob> {
  const res = await driveFetch(
    accessToken,
    `${DRIVE_API}/files/${encodeURIComponent(fileId)}?alt=media`,
  );
  return res.blob();
}

export async function deleteDriveFile(
  accessToken: string,
  fileId: string,
): Promise<void> {
  await driveFetch(accessToken, `${DRIVE_API}/files/${encodeURIComponent(fileId)}`, {
    method: 'DELETE',
  });
}

export async function findLiveLedgerOnDrive(
  accessToken: string,
  folders: DriveFolderSet,
): Promise<DriveFileItem | null> {
  const q = encodeURIComponent(
    `'${escapeDriveQuery(folders.userFolderId)}' in parents and name = 'ledger-live.json' and trashed = false`,
  );
  const res = await driveFetch(
    accessToken,
    `${DRIVE_API}/files?q=${q}&fields=files(id,name,mimeType,size,modifiedTime,appProperties)&pageSize=5`,
  );
  const data = (await res.json()) as {
    files?: Array<{
      id: string;
      name: string;
      mimeType: string;
      size?: string;
      modifiedTime?: string;
      appProperties?: Record<string, string>;
    }>;
  };
  const first = data.files?.[0];
  if (!first) return null;
  return {
    id: first.id,
    name: first.name,
    mimeType: first.mimeType,
    sizeBytes: Number(first.size || 0),
    modifiedTime: first.modifiedTime || '',
    appProperties: first.appProperties,
  };
}

export async function upsertLiveLedgerOnDrive(
  accessToken: string,
  folders: DriveFolderSet,
  username: string,
  backupData: unknown,
): Promise<DriveFileItem> {
  const existing = await findLiveLedgerOnDrive(accessToken, folders);
  const jsonText = JSON.stringify(backupData, null, 2);
  const jsonBlob = new Blob([jsonText], { type: 'application/json' });

  if (existing) {
    const res = await driveFetch(
      accessToken,
      `${DRIVE_UPLOAD_API}/files/${encodeURIComponent(existing.id)}?uploadType=media&fields=id,name,mimeType,size,modifiedTime,appProperties`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: jsonBlob,
      },
    );
    const updated = (await res.json()) as {
      id: string;
      name: string;
      mimeType?: string;
      size?: string;
      modifiedTime?: string;
      appProperties?: Record<string, string>;
    };
    return {
      id: updated.id,
      name: updated.name,
      mimeType: updated.mimeType || 'application/json',
      sizeBytes: Number(updated.size || jsonBlob.size),
      modifiedTime: updated.modifiedTime || new Date().toISOString(),
      appProperties: updated.appProperties,
    };
  }

  const safeUser = username.replace(/[^a-zA-Z0-9._-]/g, '_');
  return uploadMultipartFile(
    accessToken,
    {
      name: 'ledger-live.json',
      parents: [folders.userFolderId],
      mimeType: 'application/json',
      appProperties: {
        finledgerType: 'live_ledger',
        finledgerUser: safeUser,
      },
    },
    jsonBlob,
    'application/json',
  );
}
