import React, { useCallback, useEffect, useState } from 'react';
import { Plus, RotateCcw } from 'lucide-react';
import { apiRequest, formatCurrencyPrecise, formatEnumLabel } from '../lib/api';
import type {
  AssetCategory,
  AssetCondition,
  AuthUser,
  CompanyAsset,
  EmployeeSummary,
  RbacRole,
  SoftwareLicense,
} from '../types/hris';
import { SlideDrawer, StatusBadge, TableSkeleton } from './ui';

interface AssetsRbacTabProps {
  currentUser: AuthUser;
  allEmployees: EmployeeSummary[];
  openActionSignal: number;
  onDataChanged: () => void;
  onNotify: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
}

type SubTab = 'hardware' | 'licenses' | 'rbac';

export function AssetsRbacTab({
  currentUser,
  allEmployees,
  openActionSignal,
  onDataChanged,
  onNotify,
}: AssetsRbacTabProps) {
  const isHrAdmin = currentUser.role === 'SUPER_ADMIN' || currentUser.role === 'HR_MANAGER';
  const [subTab, setSubTab] = useState<SubTab>('hardware');
  const [assets, setAssets] = useState<CompanyAsset[]>([]);
  const [licenses, setLicenses] = useState<SoftwareLicense[]>([]);
  const [loading, setLoading] = useState(true);

  // Add Asset Drawer
  const [assetDrawerOpen, setAssetDrawerOpen] = useState(false);
  const [assetTag, setAssetTag] = useState('');
  const [assetCategory, setAssetCategory] = useState<AssetCategory>('LAPTOP');
  const [modelName, setModelName] = useState('');
  const [serialNumber, setSerialNumber] = useState('');
  const [assetAssignee, setAssetAssignee] = useState('');
  const [conditionStatus, setConditionStatus] = useState<AssetCondition>('EXCELLENT');

  // Add License Drawer
  const [licDrawerOpen, setLicDrawerOpen] = useState(false);
  const [softwareName, setSoftwareName] = useState('');
  const [vendor, setVendor] = useState('');
  const [licenseKey, setLicenseKey] = useState('');
  const [monthlyCost, setMonthlyCost] = useState('25');
  const [licAssignee, setLicAssignee] = useState('');

  const activeEmployees = allEmployees.filter((e) => e.employmentStatus !== 'EXITED');

  const loadAssets = useCallback(async () => {
    setLoading(true);
    try {
      const [a, l] = await Promise.all([
        apiRequest<CompanyAsset[]>('/api/assets'),
        apiRequest<SoftwareLicense[]>('/api/licenses'),
      ]);
      setAssets(a);
      setLicenses(l);
    } catch (err) {
      onNotify('error', 'Failed to load IT inventory', err instanceof Error ? err.message : undefined);
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    void loadAssets();
  }, [loadAssets]);

  useEffect(() => {
    if (openActionSignal > 0 && isHrAdmin) {
      if (subTab === 'licenses') setLicDrawerOpen(true);
      else setAssetDrawerOpen(true);
    }
  }, [openActionSignal, isHrAdmin]);

  const handleAddAsset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!assetTag.trim() || !modelName.trim() || !serialNumber.trim()) {
      onNotify('error', 'Missing fields', 'Asset tag, model name, and serial number are required.');
      return;
    }
    try {
      await apiRequest('/api/assets', {
        method: 'POST',
        body: JSON.stringify({
          assetTag: assetTag.trim(),
          category: assetCategory,
          modelName: modelName.trim(),
          serialNumber: serialNumber.trim(),
          assignedToEmployeeId: assetAssignee ? Number(assetAssignee) : null,
          conditionStatus,
        }),
      });
      setAssetDrawerOpen(false);
      setAssetTag('');
      setModelName('');
      setSerialNumber('');
      setAssetAssignee('');
      onNotify('success', 'Hardware asset registered');
      await loadAssets();
    } catch (err) {
      onNotify('error', 'Failed to add asset', err instanceof Error ? err.message : undefined);
    }
  };

  const handleAssignAsset = async (assetId: number, empIdStr: string) => {
    try {
      await apiRequest(`/api/assets/${assetId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          assignedToEmployeeId: empIdStr ? Number(empIdStr) : null,
          allocationStatus: empIdStr ? 'ASSIGNED' : 'RETURNED',
        }),
      });
      onNotify('success', empIdStr ? 'Asset assigned' : 'Asset returned to inventory');
      await loadAssets();
    } catch (err) {
      onNotify('error', 'Asset update failed', err instanceof Error ? err.message : undefined);
    }
  };

  const handleAddLicense = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!softwareName.trim() || !vendor.trim() || !licenseKey.trim()) {
      onNotify('error', 'Missing license details');
      return;
    }
    try {
      await apiRequest('/api/licenses', {
        method: 'POST',
        body: JSON.stringify({
          softwareName: softwareName.trim(),
          vendor: vendor.trim(),
          licenseKey: licenseKey.trim(),
          monthlyCost: Number(monthlyCost) || 0,
          assignedToEmployeeId: licAssignee ? Number(licAssignee) : null,
        }),
      });
      setLicDrawerOpen(false);
      setSoftwareName('');
      setVendor('');
      setLicenseKey('');
      setLicAssignee('');
      onNotify('success', 'Software license added');
      await loadAssets();
    } catch (err) {
      onNotify('error', 'Failed to add license', err instanceof Error ? err.message : undefined);
    }
  };

  const handleLicenseAssignOrRevoke = async (
    licenseId: number,
    empIdStr: string,
    explicitRevoke = false
  ) => {
    try {
      await apiRequest(`/api/licenses/${licenseId}`, {
        method: 'PATCH',
        body: JSON.stringify(
          explicitRevoke
            ? { assignedToEmployeeId: null, status: 'REVOKED' }
            : {
                assignedToEmployeeId: empIdStr ? Number(empIdStr) : null,
                status: empIdStr ? 'ACTIVE' : 'AVAILABLE',
              }
        ),
      });
      onNotify('success', explicitRevoke ? 'License seat revoked' : 'License assignment updated');
      await loadAssets();
    } catch (err) {
      onNotify('error', 'License update failed', err instanceof Error ? err.message : undefined);
    }
  };

  const handleRbacChange = async (employeeId: number, rbacRole: RbacRole, name: string) => {
    try {
      await apiRequest(`/api/rbac/${employeeId}`, {
        method: 'PATCH',
        body: JSON.stringify({ rbacRole }),
      });
      onNotify('success', 'Access role updated', `${name} assigned ${formatEnumLabel(rbacRole)}.`);
      onDataChanged();
    } catch (err) {
      onNotify('error', 'RBAC update failed', err instanceof Error ? err.message : undefined);
    }
  };

  const monthlySaasSpend = licenses
    .filter((l) => l.status === 'ACTIVE')
    .reduce((acc, l) => acc + l.monthlyCost, 0);

  return (
    <div className="space-y-5">
      {/* Sub-tabs & Action Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="tablist" className="inline-flex items-center gap-1 rounded-lg bg-slate-200/70 p-1">
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'hardware'}
            onClick={() => setSubTab('hardware')}
            className={`rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              subTab === 'hardware' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Hardware Assets ({assets.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'licenses'}
            onClick={() => setSubTab('licenses')}
            className={`rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              subTab === 'licenses' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            SaaS Licenses ({licenses.filter((l) => l.status === 'ACTIVE').length} active)
          </button>
          {isHrAdmin && (
            <button
              type="button"
              role="tab"
              aria-selected={subTab === 'rbac'}
              onClick={() => setSubTab('rbac')}
              className={`rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                subTab === 'rbac' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              RBAC Access Matrix
            </button>
          )}
        </div>

        {isHrAdmin && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setAssetDrawerOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Hardware
            </button>
            <button
              type="button"
              onClick={() => setLicDrawerOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap"
            >
              <Plus className="h-3.5 w-3.5" />
              Add SaaS Seat
            </button>
          </div>
        )}
      </div>

      {/* Sub-tab 1: Hardware Assets */}
      {subTab === 'hardware' && (
        <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
          {loading ? (
            <TableSkeleton rows={6} cols={6} />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                  <tr>
                    <th className="px-4 py-3">Asset Tag</th>
                    <th className="px-4 py-3">Device & Serial</th>
                    <th className="px-4 py-3">Condition</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Assigned Employee</th>
                    <th className="px-4 py-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {assets.map((asset) => (
                    <tr key={asset.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3.5 font-mono text-xs font-medium text-slate-800 whitespace-nowrap">
                        {asset.assetTag}
                      </td>
                      <td className="px-4 py-3.5">
                        <div className="font-medium text-slate-900">{asset.modelName}</div>
                        <div className="font-mono text-xs text-slate-500">
                          {formatEnumLabel(asset.category)} · S/N {asset.serialNumber}
                        </div>
                      </td>
                      <td className="px-4 py-3.5">
                        <StatusBadge status={asset.conditionStatus} />
                      </td>
                      <td className="px-4 py-3.5">
                        <StatusBadge status={asset.allocationStatus} />
                      </td>
                      <td className="px-4 py-3.5">
                        {isHrAdmin ? (
                          <select
                            aria-label={`Assign ${asset.assetTag} to employee`}
                            value={asset.assignedToEmployeeId ?? ''}
                            onChange={(e) => void handleAssignAsset(asset.id, e.target.value)}
                            className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700"
                          >
                            <option value="">Unassigned</option>
                            {activeEmployees.map((emp) => (
                              <option key={emp.id} value={emp.id}>
                                {emp.firstName} {emp.lastName} ({emp.employeeCode})
                              </option>
                            ))}
                          </select>
                        ) : (
                          <span className="text-xs font-medium text-slate-700">
                            {asset.assignedEmployeeName ?? currentUser.displayName}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3.5 text-right">
                        {isHrAdmin && asset.assignedToEmployeeId ? (
                          <button
                            type="button"
                            onClick={() => void handleAssignAsset(asset.id, '')}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                          >
                            <RotateCcw className="h-3 w-3" />
                            Return
                          </button>
                        ) : (
                          <span className="text-xs text-slate-400">Assigned</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Sub-tab 2: Software Licenses */}
      {subTab === 'licenses' && (
        <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
          <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5 text-xs">
            <span className="font-medium text-slate-600">Active SaaS Monthly Spend</span>
            <span className="font-mono text-sm font-semibold text-slate-900 tabular-nums">
              {formatCurrencyPrecise(monthlySaasSpend)} / mo
            </span>
          </div>
          {loading ? (
            <TableSkeleton rows={6} cols={6} />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                  <tr>
                    <th className="px-4 py-3">Software & Vendor</th>
                    <th className="px-4 py-3">Masked Seat Key</th>
                    <th className="px-4 py-3 text-right">Monthly Cost</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3">Assigned User</th>
                    <th className="px-4 py-3 text-right">Revoke</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {licenses.map((lic) => (
                    <tr key={lic.id} className="hover:bg-slate-50/70">
                      <td className="px-4 py-3.5">
                        <div className="font-medium text-slate-900">{lic.softwareName}</div>
                        <div className="text-xs text-slate-500">{lic.vendor}</div>
                      </td>
                      <td className="px-4 py-3.5 font-mono text-xs text-slate-600">
                        {lic.licenseKeyMasked}
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono text-xs tabular-nums text-slate-800">
                        {formatCurrencyPrecise(lic.monthlyCost)}
                      </td>
                      <td className="px-4 py-3.5">
                        <StatusBadge status={lic.status} />
                      </td>
                      <td className="px-4 py-3.5">
                        {isHrAdmin ? (
                          <select
                            aria-label={`Assign ${lic.softwareName} seat #${lic.id}`}
                            value={lic.assignedToEmployeeId ?? ''}
                            onChange={(e) =>
                              void handleLicenseAssignOrRevoke(lic.id, e.target.value, false)
                            }
                            className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700"
                          >
                            <option value="">Unassigned</option>
                            {activeEmployees.map((emp) => (
                              <option key={emp.id} value={emp.id}>
                                {emp.firstName} {emp.lastName} ({emp.employeeCode})
                              </option>
                            ))}
                          </select>
                        ) : (
                          <span className="text-xs font-medium text-slate-700">
                            {lic.assignedEmployeeName ?? currentUser.displayName}
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3.5 text-right">
                        {isHrAdmin && lic.status === 'ACTIVE' ? (
                          <button
                            type="button"
                            onClick={() => void handleLicenseAssignOrRevoke(lic.id, '', true)}
                            className="rounded-md border border-red-200 bg-white px-2.5 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 whitespace-nowrap"
                          >
                            Revoke Seat
                          </button>
                        ) : (
                          <span className="text-xs text-slate-400">Active</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Sub-tab 3: RBAC Matrix */}
      {subTab === 'rbac' && isHrAdmin && (
        <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                <tr>
                  <th className="px-5 py-3">Employee</th>
                  <th className="px-5 py-3">Department & Band</th>
                  <th className="px-5 py-3">Employment Status</th>
                  <th className="px-5 py-3">Current RBAC Role</th>
                  <th className="px-5 py-3 text-right">Assign Role</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {allEmployees.map((emp) => (
                  <tr key={emp.id} className="hover:bg-slate-50/70">
                    <td className="px-5 py-3.5">
                      <div className="font-medium text-slate-900">
                        {emp.firstName} {emp.lastName}
                      </div>
                      <div className="text-xs text-slate-500">
                        <span className="font-mono">{emp.employeeCode}</span> · {emp.designation}
                      </div>
                    </td>
                    <td className="px-5 py-3.5 text-slate-700">
                      {emp.departmentName} · <span className="font-mono text-xs">{emp.companyLevel}</span>
                    </td>
                    <td className="px-5 py-3.5">
                      <StatusBadge status={emp.employmentStatus} />
                    </td>
                    <td className="px-5 py-3.5">
                      <StatusBadge status={emp.rbacRole} />
                    </td>
                    <td className="px-5 py-3.5 text-right">
                      <select
                        aria-label={`RBAC role for ${emp.firstName} ${emp.lastName}`}
                        disabled={emp.employmentStatus === 'EXITED'}
                        value={emp.rbacRole}
                        onChange={(e) =>
                          void handleRbacChange(
                            emp.id,
                            e.target.value as RbacRole,
                            `${emp.firstName} ${emp.lastName}`
                          )
                        }
                        className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700 disabled:bg-slate-100"
                      >
                        <option value="ADMIN">Admin</option>
                        <option value="HR_MANAGER">HR Manager</option>
                        <option value="TEAM_LEAD">Team Lead</option>
                        <option value="EMPLOYEE">Employee</option>
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Add Hardware Asset Drawer */}
      <SlideDrawer
        open={assetDrawerOpen}
        onClose={() => setAssetDrawerOpen(false)}
        title="Register Hardware Asset"
        widthClass="max-w-md"
      >
        <form onSubmit={(e) => void handleAddAsset(e)} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="ast-tag" className="block text-xs font-medium text-slate-700">
                Asset Tag *
              </label>
              <input
                id="ast-tag"
                type="text"
                value={assetTag}
                onChange={(e) => setAssetTag(e.target.value)}
                placeholder="AST-LP-115"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
              />
            </div>
            <div>
              <label htmlFor="ast-cat" className="block text-xs font-medium text-slate-700">
                Category
              </label>
              <select
                id="ast-cat"
                value={assetCategory}
                onChange={(e) => setAssetCategory(e.target.value as AssetCategory)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="LAPTOP">Laptop</option>
                <option value="MONITOR">Monitor</option>
                <option value="ID_CARD">ID Card</option>
                <option value="PHONE">Phone</option>
                <option value="ACCESSORY">Accessory</option>
              </select>
            </div>
          </div>
          <div>
            <label htmlFor="ast-model" className="block text-xs font-medium text-slate-700">
              Model Name *
            </label>
            <input
              id="ast-model"
              type="text"
              value={modelName}
              onChange={(e) => setModelName(e.target.value)}
              placeholder='MacBook Pro 14" M4 Pro'
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="ast-serial" className="block text-xs font-medium text-slate-700">
                Serial Number *
              </label>
              <input
                id="ast-serial"
                type="text"
                value={serialNumber}
                onChange={(e) => setSerialNumber(e.target.value)}
                placeholder="C02M99PLMD1V"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
              />
            </div>
            <div>
              <label htmlFor="ast-cond" className="block text-xs font-medium text-slate-700">
                Condition
              </label>
              <select
                id="ast-cond"
                value={conditionStatus}
                onChange={(e) => setConditionStatus(e.target.value as AssetCondition)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="EXCELLENT">Excellent</option>
                <option value="GOOD">Good</option>
                <option value="FAIR">Fair</option>
                <option value="NEEDS_REPAIR">Needs Repair</option>
              </select>
            </div>
          </div>
          <div>
            <label htmlFor="ast-assignee" className="block text-xs font-medium text-slate-700">
              Assign To Employee (Optional)
            </label>
            <select
              id="ast-assignee"
              value={assetAssignee}
              onChange={(e) => setAssetAssignee(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              <option value="">Keep in Inventory (Available)</option>
              {activeEmployees.map((emp) => (
                <option key={emp.id} value={emp.id}>
                  {emp.firstName} {emp.lastName} ({emp.employeeCode})
                </option>
              ))}
            </select>
          </div>
          <div className="flex justify-end gap-3 border-t border-slate-200 pt-4">
            <button
              type="button"
              onClick={() => setAssetDrawerOpen(false)}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800"
            >
              Add Asset
            </button>
          </div>
        </form>
      </SlideDrawer>

      {/* Add Software License Drawer */}
      <SlideDrawer
        open={licDrawerOpen}
        onClose={() => setLicDrawerOpen(false)}
        title="Add Software License Seat"
        widthClass="max-w-md"
      >
        <form onSubmit={(e) => void handleAddLicense(e)} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="lic-name" className="block text-xs font-medium text-slate-700">
                Software Name *
              </label>
              <input
                id="lic-name"
                type="text"
                value={softwareName}
                onChange={(e) => setSoftwareName(e.target.value)}
                placeholder="Slack Enterprise"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label htmlFor="lic-vendor" className="block text-xs font-medium text-slate-700">
                Vendor *
              </label>
              <input
                id="lic-vendor"
                type="text"
                value={vendor}
                onChange={(e) => setVendor(e.target.value)}
                placeholder="Salesforce"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="lic-key" className="block text-xs font-medium text-slate-700">
                Seat Key (Auto-masked) *
              </label>
              <input
                id="lic-key"
                type="text"
                value={licenseKey}
                onChange={(e) => setLicenseKey(e.target.value)}
                placeholder="SLK-ENT-2026-9910"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
              />
            </div>
            <div>
              <label htmlFor="lic-cost" className="block text-xs font-medium text-slate-700">
                Monthly Cost (USD)
              </label>
              <input
                id="lic-cost"
                type="number"
                min="0"
                step="0.01"
                value={monthlyCost}
                onChange={(e) => setMonthlyCost(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
              />
            </div>
          </div>
          <div>
            <label htmlFor="lic-emp" className="block text-xs font-medium text-slate-700">
              Assign To Employee (Optional)
            </label>
            <select
              id="lic-emp"
              value={licAssignee}
              onChange={(e) => setLicAssignee(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              <option value="">Unassigned (Available)</option>
              {activeEmployees.map((emp) => (
                <option key={emp.id} value={emp.id}>
                  {emp.firstName} {emp.lastName} ({emp.employeeCode})
                </option>
              ))}
            </select>
          </div>
          <div className="flex justify-end gap-3 border-t border-slate-200 pt-4">
            <button
              type="button"
              onClick={() => setLicDrawerOpen(false)}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800"
            >
              Add Seat
            </button>
          </div>
        </form>
      </SlideDrawer>
    </div>
  );
}
