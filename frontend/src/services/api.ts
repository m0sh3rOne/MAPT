import axios from 'axios';
import {
  User, Device, DeviceInventory, DeviceGroup, DeviceActionHistory,
  Package, PackageVersion, Script, ScriptVersion,
  Deployment, DeploymentTarget, JobLog, AuditLog, WolResult,
  McpStatus, McpTestConnectionResponse,
  UserProfileBackup, ProfileBackupSummary, ProfileBackupCreateRequest, ProfileRestoreRequest,
  MirrorStatus, MirrorStartPayload
} from '../types';

const API_BASE_URL = '/api/v1';

export const apiClient = axios.create({
  baseURL: API_BASE_URL,
  withCredentials: true,
});

apiClient.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error.response?.status === 401) {
      localStorage.removeItem('mapt_token');
      localStorage.removeItem('mapt_user');
      if (window.location.pathname !== '/login') {
        window.location.href = '/login';
      }
    }
    return Promise.reject(error);
  }
);

export const api = {
  // Auth & Profile
  login: async (username: string, password: string) => {
    const res = await apiClient.post('/auth/login', { username, password });
    return res.data;
  },
  verify2fa: async (mfa_token: string, code: string) => {
    const res = await apiClient.post('/auth/2fa/verify', { mfa_token, code });
    return res.data;
  },
  refresh2faQr: async (mfa_token: string, issuer_name: string): Promise<{ issuer_name: string; otpauth_uri: string; qr_svg: string }> => {
    const res = await apiClient.post('/auth/2fa/qr', { mfa_token, issuer_name });
    return res.data;
  },
  logout: async () => {
    const res = await apiClient.post('/auth/logout');
    return res.data;
  },
  resetUser2fa: async (userId: string) => {
    const res = await apiClient.post(`/auth/users/${userId}/reset-2fa`);
    return res.data;
  },
  getMe: async (): Promise<User> => {
    const res = await apiClient.get('/auth/me');
    return res.data;
  },
  updateProfile: async (data: { email?: string }): Promise<User> => {
    const res = await apiClient.put('/auth/profile', data);
    return res.data;
  },
  changePassword: async (current_password: string, new_password: string): Promise<{ message: string }> => {
    const res = await apiClient.post('/auth/change-password', { current_password, new_password });
    return res.data;
  },
  getEnrollmentToken: async (): Promise<{ enrollment_token: string }> => {
    const res = await apiClient.get('/auth/enrollment-token');
    return res.data;
  },

  // Users Management (Admin / Super Admin)
  getUsers: async (): Promise<User[]> => {
    const res = await apiClient.get('/auth/users');
    return res.data;
  },
  getUser: async (id: string): Promise<User> => {
    const res = await apiClient.get(`/auth/users/${id}`);
    return res.data;
  },
  createUser: async (data: { username: string; password: string; email?: string; role?: string }): Promise<User> => {
    const res = await apiClient.post('/auth/users', data);
    return res.data;
  },
  updateUser: async (id: string, data: { username?: string; email?: string; password?: string; role?: string; is_active?: boolean }): Promise<User> => {
    const res = await apiClient.put(`/auth/users/${id}`, data);
    return res.data;
  },
  deleteUser: async (id: string): Promise<{ message: string }> => {
    const res = await apiClient.delete(`/auth/users/${id}`);
    return res.data;
  },

  // Devices
  getDevices: async (): Promise<Device[]> => {
    const res = await apiClient.get('/admin/devices');
    return res.data;
  },
  getDevice: async (id: string): Promise<Device> => {
    const res = await apiClient.get(`/admin/devices/${id}`);
    return res.data;
  },
  getDeviceInventory: async (id: string): Promise<DeviceInventory | null> => {
    const res = await apiClient.get(`/admin/devices/${id}/inventory`);
    return res.data;
  },
  getDeviceActions: async (id: string): Promise<DeviceActionHistory[]> => {
    const res = await apiClient.get(`/admin/devices/${id}/actions`);
    return res.data;
  },
  exportDeviceExecutionLogs: async (id: string): Promise<{ blob: Blob; filename: string }> => {
    const res = await apiClient.get(`/admin/devices/${id}/execution-logs/export`, {
      responseType: 'blob',
    });
    let filename = `mapt_logs_execution_${id}.txt`;
    const disposition = res.headers['content-disposition'];
    if (disposition) {
      const match = disposition.match(/filename="?([^";]+)"?/);
      if (match && match[1]) {
        filename = match[1];
      }
    }
    return { blob: res.data, filename };
  },
  clearDeviceActions: async (id: string): Promise<{ success: boolean; count: number; message: string }> => {
    const res = await apiClient.delete(`/admin/devices/${id}/actions`);
    return res.data;
  },
  deleteDeviceAction: async (id: string, targetId: string): Promise<{ success: boolean; count: number; message: string }> => {
    const res = await apiClient.delete(`/admin/devices/${id}/actions/${targetId}`);
    return res.data;
  },
  enableDevice: async (id: string): Promise<Device> => {
    const res = await apiClient.post(`/admin/devices/${id}/enable`);
    return res.data;
  },
  disableDevice: async (id: string): Promise<Device> => {
    const res = await apiClient.post(`/admin/devices/${id}/disable`);
    return res.data;
  },
  approveDevice: async (id: string): Promise<Device> => {
    const res = await apiClient.post(`/admin/devices/${id}/approve`);
    return res.data;
  },
  unapproveDevice: async (id: string): Promise<Device> => {
    const res = await apiClient.post(`/admin/devices/${id}/unapprove`);
    return res.data;
  },
  approveDevicesBatch: async (deviceIds: string[]): Promise<{ status: string; count: number; message: string }> => {
    const res = await apiClient.post('/admin/devices/batch-approve', {
      device_ids: deviceIds
    });
    return res.data;
  },
  deleteDevice: async (id: string, uninstallAgent: boolean = true) => {
    const res = await apiClient.delete(`/admin/devices/${id}`, {
      params: { uninstall_agent: uninstallAgent }
    });
    return res.data;
  },
  deleteDevicesBatch: async (deviceIds: string[], uninstallAgent: boolean = true): Promise<{ status: string; count: number; message: string }> => {
    const res = await apiClient.post('/admin/devices/batch-delete', {
      device_ids: deviceIds,
      uninstall_agent: uninstallAgent
    });
    return res.data;
  },
  acknowledgeDeviceRename: async (id: string, deleteOldRecords: boolean = true): Promise<Device> => {
    const res = await apiClient.post(`/admin/devices/${id}/acknowledge-rename`, null, {
      params: { delete_old_records: deleteOldRecords }
    });
    return res.data;
  },
  syncDeviceWinsName: async (id: string): Promise<Device> => {
    const res = await apiClient.post(`/admin/devices/${id}/sync-wins-name`);
    return res.data;
  },
  updateDevice: async (id: string, data: { hostname?: string }): Promise<Device> => {
    const res = await apiClient.patch(`/admin/devices/${id}`, data);
    return res.data;
  },
  wakeDevice: async (id: string, broadcastIp?: string, port?: number): Promise<WolResult> => {
    const res = await apiClient.post(`/admin/devices/${id}/wol`, {
      broadcast_ip: broadcastIp,
      port: port
    });
    return res.data;
  },
  wakeDevices: async (deviceIds: string[], broadcastIp?: string, port?: number): Promise<WolResult[]> => {
    const res = await apiClient.post('/admin/devices/wol/batch', {
      device_ids: deviceIds,
      broadcast_ip: broadcastIp,
      port: port
    });
    return res.data;
  },
  sendCustomWol: async (macAddress: string, broadcastIp?: string, port?: number): Promise<WolResult> => {
    const res = await apiClient.post('/admin/devices/wol/custom', {
      mac_address: macAddress,
      broadcast_ip: broadcastIp,
      port: port
    });
    return res.data;
  },

  // Groups
  getGroups: async (): Promise<DeviceGroup[]> => {
    const res = await apiClient.get('/admin/groups');
    return res.data;
  },
  wakeGroup: async (groupId: string, broadcastIp?: string, port?: number): Promise<WolResult[]> => {
    const res = await apiClient.post(`/admin/groups/${groupId}/wol`, {
      broadcast_ip: broadcastIp,
      port: port
    });
    return res.data;
  },
  createGroup: async (name: string, description?: string, operator_ids?: string[]): Promise<DeviceGroup> => {
    const res = await apiClient.post('/admin/groups', { name, description, operator_ids });
    return res.data;
  },
  updateGroup: async (id: string, name: string, description?: string, operator_ids?: string[]): Promise<DeviceGroup> => {
    const res = await apiClient.put(`/admin/groups/${id}`, { name, description, operator_ids });
    return res.data;
  },
  deleteGroup: async (id: string) => {
    const res = await apiClient.delete(`/admin/groups/${id}`);
    return res.data;
  },
  addDevicesToGroup: async (groupId: string, deviceIds: string[]) => {
    const res = await apiClient.post(`/admin/groups/${groupId}/devices`, { device_ids: deviceIds });
    return res.data;
  },
  setGroupDevices: async (groupId: string, deviceIds: string[]) => {
    const res = await apiClient.put(`/admin/groups/${groupId}/devices`, { device_ids: deviceIds });
    return res.data;
  },
  removeDeviceFromGroup: async (groupId: string, deviceId: string) => {
    const res = await apiClient.delete(`/admin/groups/${groupId}/devices/${deviceId}`);
    return res.data;
  },

  // Packages
  getPackages: async (): Promise<Package[]> => {
    const res = await apiClient.get('/admin/packages');
    return res.data;
  },
  getPackage: async (id: string): Promise<Package> => {
    const res = await apiClient.get(`/admin/packages/${id}`);
    return res.data;
  },
  createPackage: async (data: { name: string; description?: string; package_type: string }): Promise<Package> => {
    const res = await apiClient.post('/admin/packages', data);
    return res.data;
  },
  createPackageWithFile: async (
    formData: FormData,
    onProgress?: (percent: number, loaded: number, total: number) => void
  ): Promise<Package> => {
    const res = await apiClient.post('/admin/packages/upload', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
      onUploadProgress: (progressEvent) => {
        if (progressEvent.total && onProgress) {
          const percent = Math.round((progressEvent.loaded * 100) / progressEvent.total);
          onProgress(percent, progressEvent.loaded, progressEvent.total);
        }
      },
    });
    return res.data;
  },
  getPackageVersions: async (id: string): Promise<PackageVersion[]> => {
    const res = await apiClient.get(`/admin/packages/${id}/versions`);
    return res.data;
  },
  uploadPackageVersion: async (
    packageId: string,
    formData: FormData,
    onProgress?: (percent: number, loaded: number, total: number) => void
  ): Promise<PackageVersion> => {
    const res = await apiClient.post(`/admin/packages/${packageId}/versions`, formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
      onUploadProgress: (progressEvent) => {
        if (progressEvent.total && onProgress) {
          const percent = Math.round((progressEvent.loaded * 100) / progressEvent.total);
          onProgress(percent, progressEvent.loaded, progressEvent.total);
        }
      },
    });
    return res.data;
  },
  updatePackage: async (id: string, data: { name?: string; description?: string; package_type?: string }): Promise<Package> => {
    const res = await apiClient.put(`/admin/packages/${id}`, data);
    return res.data;
  },
  updatePackageVersion: async (packageId: string, versionId: string, data: {
    run_with?: string;
    run_with_args?: string;
    package_args?: string;
    run_as_admin?: boolean;
    is_interactive?: boolean;
    destination_folder?: string;
    install_command?: string;
    uninstall_command?: string;
  }): Promise<PackageVersion> => {
    const res = await apiClient.put(`/admin/packages/${packageId}/versions/${versionId}`, data);
    return res.data;
  },
  deletePackage: async (id: string) => {
    const res = await apiClient.delete(`/admin/packages/${id}`);
    return res.data;
  },
  exportPackage: async (packageId: string, versionId?: string): Promise<{ blob: Blob; filename: string }> => {
    const res = await apiClient.get(`/admin/packages/${packageId}/export`, {
      params: versionId ? { version_id: versionId } : undefined,
      responseType: 'blob',
    });
    let filename = `mapt_package_${packageId}.zip`;
    const disposition = res.headers['content-disposition'];
    if (disposition) {
      const match = disposition.match(/filename="?([^";]+)"?/);
      if (match && match[1]) {
        filename = match[1];
      }
    }
    return { blob: res.data, filename };
  },
  inspectPackageZip: async (file: File): Promise<any> => {
    const formData = new FormData();
    formData.append('file', file);
    const res = await apiClient.post('/admin/packages/inspect-zip', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
    return res.data;
  },
  importPackageZip: async (
    formData: FormData,
    onProgress?: (percent: number, loaded: number, total: number) => void
  ): Promise<Package> => {
    const res = await apiClient.post('/admin/packages/import-zip', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
      onUploadProgress: (progressEvent) => {
        if (progressEvent.total && onProgress) {
          const percent = Math.round((progressEvent.loaded * 100) / progressEvent.total);
          onProgress(percent, progressEvent.loaded, progressEvent.total);
        }
      },
    });
    return res.data;
  },

  // Scripts
  getScripts: async (): Promise<Script[]> => {
    const res = await apiClient.get('/admin/scripts');
    return res.data;
  },
  getScript: async (id: string): Promise<Script> => {
    const res = await apiClient.get(`/admin/scripts/${id}`);
    return res.data;
  },
  createScript: async (data: { name: string; description?: string; language: string; initial_content: string; timeout_seconds: number }): Promise<Script> => {
    const res = await apiClient.post('/admin/scripts', data);
    return res.data;
  },
  getScriptVersions: async (id: string): Promise<ScriptVersion[]> => {
    const res = await apiClient.get(`/admin/scripts/${id}/versions`);
    return res.data;
  },
  addScriptVersion: async (scriptId: string, data: { content: string; timeout_seconds: number }): Promise<ScriptVersion> => {
    const res = await apiClient.post(`/admin/scripts/${scriptId}/versions`, data);
    return res.data;
  },
  deleteScript: async (id: string) => {
    const res = await apiClient.delete(`/admin/scripts/${id}`);
    return res.data;
  },

  // Deployments
  getDeployments: async (): Promise<Deployment[]> => {
    const res = await apiClient.get('/admin/deployments');
    return res.data;
  },
  getDeployment: async (id: string): Promise<Deployment> => {
    const res = await apiClient.get(`/admin/deployments/${id}`);
    return res.data;
  },
  getDeploymentTargets: async (id: string): Promise<DeploymentTarget[]> => {
    const res = await apiClient.get(`/admin/deployments/${id}/targets`);
    return res.data;
  },
  createDeployment: async (data: any): Promise<Deployment> => {
    const res = await apiClient.post('/admin/deployments', data);
    return res.data;
  },
  cancelDeployment: async (id: string): Promise<Deployment> => {
    const res = await apiClient.post(`/admin/deployments/${id}/cancel`);
    return res.data;
  },
  cancelDeploymentTarget: async (deploymentId: string, targetId: string): Promise<DeploymentTarget> => {
    const res = await apiClient.post(`/admin/deployments/${deploymentId}/targets/${targetId}/cancel`);
    return res.data;
  },
  deleteDeployment: async (id: string): Promise<{ success: boolean; count: number; message: string }> => {
    const res = await apiClient.delete(`/admin/deployments/${id}`);
    return res.data;
  },
  clearFinishedDeployments: async (): Promise<{ success: boolean; count: number; message: string }> => {
    const res = await apiClient.delete('/admin/deployments/clear-finished');
    return res.data;
  },
  bulkDeleteDeployments: async (deploymentIds: string[]): Promise<{ success: boolean; count: number; message: string }> => {
    const res = await apiClient.post('/admin/deployments/bulk-delete', { deployment_ids: deploymentIds });
    return res.data;
  },
  retryDeploymentTarget: async (deploymentId: string, targetId: string): Promise<DeploymentTarget> => {
    const res = await apiClient.post(`/admin/deployments/${deploymentId}/targets/${targetId}/retry`);
    return res.data;
  },
  getTargetLogs: async (deploymentId: string, targetId: string): Promise<JobLog[]> => {
    const res = await apiClient.get(`/admin/deployments/${deploymentId}/targets/${targetId}/logs`);
    return res.data;
  },

  // Audit
  getAuditLogs: async (): Promise<AuditLog[]> => {
    const res = await apiClient.get('/admin/audit');
    return res.data;
  },
  exportAuditLogs: async (): Promise<Blob> => {
    const res = await apiClient.get('/admin/audit/export', { responseType: 'blob' });
    return res.data;
  },
  clearAuditLogs: async (): Promise<{ success: boolean; count: number; message: string }> => {
    const res = await apiClient.delete('/admin/audit/clear');
    return res.data;
  },
  bulkDeleteAuditLogs: async (logIds: string[]): Promise<{ success: boolean; count: number; message: string }> => {
    const res = await apiClient.post('/admin/audit/bulk-delete', { log_ids: logIds });
    return res.data;
  },
  deleteAuditLog: async (logId: string): Promise<{ success: boolean; count: number; message: string }> => {
    const res = await apiClient.delete(`/admin/audit/${logId}`);
    return res.data;
  },

  // Super Admin - MCP Server
  getMcpStatus: async (): Promise<McpStatus> => {
    const res = await apiClient.get('/admin/mcp/status');
    return res.data;
  },
  toggleMcpServer: async (enabled: boolean): Promise<McpStatus> => {
    const res = await apiClient.post('/admin/mcp/toggle', { enabled });
    return res.data;
  },
  updateMcpSettings: async (settings: { port?: number; custom_host?: string; allowed_ips?: string }): Promise<McpStatus> => {
    const res = await apiClient.put('/admin/mcp/settings', settings);
    return res.data;
  },
  testMcpConnection: async (payload?: { username?: string; password?: string; api_url?: string }): Promise<McpTestConnectionResponse> => {
    const res = await apiClient.post('/admin/mcp/test-connection', payload || {});
    return res.data;
  },
  revealMcpTotpSecret: async (password: string): Promise<{ username: string; totp_secret: string; totp_enabled: boolean }> => {
    const res = await apiClient.post('/admin/mcp/reveal-totp-secret', { password });
    return res.data;
  },

  // Windows User Profile Backup & Migration
  getProfiles: async (params?: { search?: string; status?: string; skip?: number; limit?: number }): Promise<UserProfileBackup[]> => {
    const res = await apiClient.get('/admin/profiles', { params });
    return res.data;
  },
  getProfilesSummary: async (): Promise<ProfileBackupSummary> => {
    const res = await apiClient.get('/admin/profiles/summary');
    return res.data;
  },
  getProfile: async (id: string): Promise<UserProfileBackup> => {
    const res = await apiClient.get(`/admin/profiles/${id}`);
    return res.data;
  },
  triggerProfileBackup: async (payload: ProfileBackupCreateRequest): Promise<UserProfileBackup> => {
    const res = await apiClient.post('/admin/profiles/backup', payload);
    return res.data;
  },
  triggerProfileRestore: async (backupId: string, payload: ProfileRestoreRequest): Promise<{ message: string; deployment_id: string; backup_id: string }> => {
    const res = await apiClient.post(`/admin/profiles/${backupId}/restore`, payload);
    return res.data;
  },
  cancelProfileBackup: async (backupId: string): Promise<UserProfileBackup> => {
    const res = await apiClient.post(`/admin/profiles/${backupId}/cancel`);
    return res.data;
  },
  checkProfileStorage: async (estimatedSizeBytes: number = 0): Promise<{ server_free_bytes: number; server_total_bytes: number; server_used_bytes: number; message: string }> => {
    const res = await apiClient.get('/admin/profiles/storage-check', { params: { estimated_size_bytes: estimatedSizeBytes } });
    return res.data;
  },
  deleteProfileBackup: async (backupId: string): Promise<{ message: string }> => {
    const res = await apiClient.delete(`/admin/profiles/${backupId}`);
    return res.data;
  },
  getProfileDownloadUrl: (backupId: string): string => {
    const token = localStorage.getItem('mapt_token') || sessionStorage.getItem('mapt_token');
    return `/api/v1/admin/profiles/${backupId}/download${token ? `?token=${encodeURIComponent(token)}` : ''}`;
  },
  downloadProfileBlob: async (backupId: string): Promise<Blob> => {
    const res = await apiClient.get(`/admin/profiles/${backupId}/download`, {
      responseType: 'blob'
    });
    return res.data;
  },
  importProfileBackup: async (
    file: File,
    profileName?: string,
    sourceHostname?: string,
    userSid?: string,
    notes?: string,
    onUploadProgress?: (progressEvent: any) => void
  ): Promise<UserProfileBackup> => {
    const formData = new FormData();
    formData.append('file', file);
    if (profileName) formData.append('profile_name', profileName);
    if (sourceHostname) formData.append('source_hostname', sourceHostname);
    if (userSid) formData.append('user_sid', userSid);
    if (notes) formData.append('notes', notes);

    const res = await apiClient.post('/admin/profiles/import', formData, {
      headers: {
        'Content-Type': 'multipart/form-data',
      },
      onUploadProgress,
    });
    return res.data;
  },

  // AppMirror Remote Screen & Control
  getMirrorStatus: async (deviceId: string): Promise<MirrorStatus> => {
    const res = await apiClient.get(`/admin/devices/${deviceId}/mirror/status`);
    return res.data;
  },
  startMirror: async (deviceId: string, payload: MirrorStartPayload): Promise<{
    status: string;
    deployment_id: string;
    mode: string;
    port: number;
    web_username: string;
    matches_mapt_password: boolean;
    message: string;
  }> => {
    const res = await apiClient.post(`/admin/devices/${deviceId}/mirror/start`, payload);
    return res.data;
  },
  stopMirror: async (deviceId: string): Promise<{
    status: string;
    deployment_id: string;
    message: string;
  }> => {
    const res = await apiClient.post(`/admin/devices/${deviceId}/mirror/stop`);
    return res.data;
  },
  purgeMirror: async (deviceId: string): Promise<{
    status: string;
    deployment_id: string;
    message: string;
  }> => {
    const res = await apiClient.post(`/admin/devices/${deviceId}/mirror/purge`);
    return res.data;
  },
  getMirrorWsUrl: (deviceId: string): string => {
    const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
    // Le cookie HttpOnly `mapt_access_token` est transmis automatiquement par le navigateur
    return `${proto}://${window.location.host}/api/v1/admin/devices/${deviceId}/mirror/ws`;
  },

  // Super Admin - Réseau Serveur (Netplan)
  getNetplanConfig: async (): Promise<{
    filename: string;
    has_backup: boolean;
    raw_yaml: string;
    interfaces: Array<{
      name: string;
      dhcp4: boolean;
      address: string;
      gateway: string;
      nameservers: string[];
      search_domains: string[];
      is_default_route: boolean;
      policy_routing: boolean;
    }>;
    live: {
      interfaces_live: Array<{ name: string; status: string; addresses: string[] }>;
      routes_main: string;
      rules: string;
      host_access_ok: boolean;
      error?: string | null;
    };
  }> => {
    const res = await apiClient.get('/admin/network/netplan');
    return res.data;
  },
  updateNetplanConfig: async (payload: {
    filename?: string;
    mode: 'structured' | 'raw';
    interfaces?: Array<{
      name: string;
      dhcp4: boolean;
      address: string;
      gateway: string;
      nameservers: string[];
      search_domains: string[];
      is_default_route: boolean;
      policy_routing: boolean;
    }>;
    raw_yaml?: string;
    dry_run?: boolean;
  }): Promise<{
    success: boolean;
    dry_run: boolean;
    message: string;
    generated_yaml: string;
  }> => {
    const res = await apiClient.post('/admin/network/netplan', payload);
    return res.data;
  },
  restoreNetplanBackup: async (): Promise<{
    success: boolean;
    message: string;
    raw_yaml: string;
  }> => {
    const res = await apiClient.post('/admin/network/netplan/restore');
    return res.data;
  },

  // Agent Versioning & Upgrade
  getServerAgentVersion: async (): Promise<{ version: string }> => {
    const res = await apiClient.get('/admin/devices/agent-version');
    return res.data;
  },
  upgradeDeviceAgent: async (deviceId: string): Promise<{
    success: boolean;
    deployment_id: string;
    target_version: string;
    message: string;
  }> => {
    const res = await apiClient.post(`/admin/devices/${deviceId}/upgrade-agent`);
    return res.data;
  },

  // Super Admin - Mise à jour du serveur MAPT (GitHub -> update-server-production.sh)
  checkSystemUpdate: async (): Promise<{
    ok: boolean;
    is_git_repo: boolean;
    branch?: string;
    remote_url?: string;
    local?: { hash: string; short_hash: string; subject: string; date: string; author: string } | null;
    remote?: { hash: string; short_hash: string; subject: string; date: string; author: string } | null;
    local_agent_version?: string | null;
    remote_agent_version?: string | null;
    commits_behind: number;
    update_available: boolean;
    pending_commits: Array<{ short_hash: string; subject: string; date: string; author: string }>;
    remote_error?: string | null;
    checked_at?: string;
    updater_state?: {
      status: 'idle' | 'running' | 'succeeded' | 'failed';
      started_at?: string | null;
      finished_at?: string | null;
      exit_code?: number | null;
      from_commit?: string | null;
      new_commit?: string | null;
      error?: string | null;
    };
  }> => {
    const res = await apiClient.get('/admin/system/update/check');
    return res.data;
  },
  getSystemUpdateStatus: async (): Promise<{
    ok: boolean;
    status: 'idle' | 'running' | 'succeeded' | 'failed';
    started_at?: string | null;
    finished_at?: string | null;
    exit_code?: number | null;
    from_commit?: string | null;
    new_commit?: string | null;
    error?: string | null;
    logs: string;
  }> => {
    const res = await apiClient.get('/admin/system/update/status');
    return res.data;
  },
  runSystemUpdate: async (password: string): Promise<{
    ok: boolean;
    status: string;
    started_at?: string;
    from_commit?: string;
    message: string;
  }> => {
    const res = await apiClient.post('/admin/system/update/run', { password });
    return res.data;
  },
};

