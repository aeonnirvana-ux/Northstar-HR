import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Search,
  GitFork,
  Users,
  ChevronDown,
  ChevronRight,
  SlidersHorizontal,
  Award,
  UserCheck,
  Building2,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import type {
  AuthUser,
  Department,
  LeadershipMatrixRow,
  LeadershipOverview,
} from '../types/hris';
import { EmptyState, SlideDrawer, StatusBadge, TableSkeleton } from './ui';

interface LeadershipTabProps {
  currentUser: AuthUser;
  departments: Department[];
  refreshSignal: number;
  onDataChanged: () => void;
  onNotify: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
}

interface TreeNode {
  member: LeadershipMatrixRow;
  children: TreeNode[];
}

function buildOrgTree(rows: LeadershipMatrixRow[]): TreeNode[] {
  const activeRows = rows.filter((r) => r.employmentStatus !== 'EXITED');
  const map = new Map<number, TreeNode>();
  for (const member of activeRows) {
    map.set(member.id, { member, children: [] });
  }

  const roots: TreeNode[] = [];
  for (const member of activeRows) {
    const node = map.get(member.id)!;
    if (member.reportingManagerId && map.has(member.reportingManagerId) && member.reportingManagerId !== member.id) {
      map.get(member.reportingManagerId)!.children.push(node);
    } else {
      roots.push(node);
    }
  }

  const sortNodes = (nodes: TreeNode[]) => {
    nodes.sort((a, b) => {
      if (a.member.companyLevel !== b.member.companyLevel) {
        return b.member.companyLevel.localeCompare(a.member.companyLevel);
      }
      return a.member.employeeName.localeCompare(b.member.employeeName);
    });
    for (const n of nodes) sortNodes(n.children);
  };
  sortNodes(roots);
  return roots;
}

function OrgTreeBranch({
  node,
  depth,
  collapsedIds,
  canEdit,
  onToggleCollapse,
  onReassign,
}: {
  node: TreeNode;
  depth: number;
  collapsedIds: Set<number>;
  canEdit: boolean;
  onToggleCollapse: (id: number) => void;
  onReassign: (row: LeadershipMatrixRow) => void;
}) {
  const { member, children } = node;
  const isCollapsed = collapsedIds.has(member.id);
  const hasChildren = children.length > 0;

  return (
    <div className={depth > 0 ? 'ml-5 sm:ml-8 border-l border-slate-200 pl-4 pt-3' : 'pt-1'}>
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-4 py-3 hover:border-slate-300 transition-colors">
        <div className="flex items-start gap-2.5 min-w-0">
          {hasChildren ? (
            <button
              type="button"
              onClick={() => onToggleCollapse(member.id)}
              aria-label={isCollapsed ? `Expand ${member.employeeName} team` : `Collapse ${member.employeeName} team`}
              className="mt-0.5 rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
            >
              {isCollapsed ? (
                <ChevronRight className="h-4 w-4" />
              ) : (
                <ChevronDown className="h-4 w-4" />
              )}
            </button>
          ) : (
            <span className="mt-0.5 inline-block h-6 w-6 shrink-0" aria-hidden="true" />
          )}

          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-sm text-slate-900">{member.employeeName}</span>
              <span className="font-mono text-[11px] text-slate-500">
                {member.employeeCode} · Band {member.companyLevel}
              </span>
              {member.departmentHead && (
                <span className="rounded border border-blue-200 bg-blue-50 px-1.5 py-0.5 text-[11px] font-medium text-blue-700">
                  Dept Head
                </span>
              )}
              {member.reportingManager && (
                <span className="rounded border border-slate-200 bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-700">
                  Manager
                </span>
              )}
              {member.performanceReviewer && (
                <span className="rounded border border-emerald-200 bg-emerald-50 px-1.5 py-0.5 text-[11px] font-medium text-emerald-700">
                  Reviewer
                </span>
              )}
            </div>
            <p className="mt-0.5 text-xs text-slate-500">
              {member.designation} · {member.departmentName}
              {member.assignedReviewerName ? ` · Reviewer: ${member.assignedReviewerName}` : ''}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <div className="text-right font-mono text-xs text-slate-600 tabular-nums">
            <span>{member.directReportsCount} direct</span>
            <span className="mx-1.5 text-slate-300">|</span>
            <span>{member.assignedRevieweesCount} reviewees</span>
          </div>
          {canEdit && (
            <button
              type="button"
              onClick={() => onReassign(member)}
              className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              Reassign
            </button>
          )}
        </div>
      </div>

      {hasChildren && !isCollapsed && (
        <div className="space-y-1">
          {children.map((child) => (
            <OrgTreeBranch
              key={child.member.id}
              node={child}
              depth={depth + 1}
              collapsedIds={collapsedIds}
              canEdit={canEdit}
              onToggleCollapse={onToggleCollapse}
              onReassign={onReassign}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export function LeadershipTab({
  currentUser,
  departments,
  refreshSignal,
  onDataChanged,
  onNotify,
}: LeadershipTabProps) {
  const isHrAdmin = currentUser.role === 'SUPER_ADMIN' || currentUser.role === 'HR_MANAGER';
  const [data, setData] = useState<LeadershipOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [viewMode, setViewMode] = useState<'matrix' | 'tree'>('matrix');
  const [roleFilter, setRoleFilter] = useState<'ALL' | 'DEPT_HEAD' | 'MANAGER' | 'REVIEWER'>('ALL');
  const [search, setSearch] = useState('');
  const [deptFilter, setDeptFilter] = useState('');
  const [collapsedIds, setCollapsedIds] = useState<Set<number>>(new Set());

  // Reassign Manager / Reviewer Drawer
  const [editingRow, setEditingRow] = useState<LeadershipMatrixRow | null>(null);
  const [reportingManagerId, setReportingManagerId] = useState('');
  const [assignedReviewerId, setAssignedReviewerId] = useState('');
  const [isDeptHead, setIsDeptHead] = useState(false);
  const [isManager, setIsManager] = useState(false);
  const [isReviewer, setIsReviewer] = useState(false);
  const [saving, setSaving] = useState(false);

  const fetchOverview = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiRequest<LeadershipOverview>('/api/leadership/overview');
      setData(res);
    } catch (err) {
      onNotify(
        'error',
        'Failed to load leadership hierarchy',
        err instanceof Error ? err.message : undefined
      );
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    void fetchOverview();
  }, [fetchOverview, refreshSignal]);

  const openReassignModal = (row: LeadershipMatrixRow) => {
    setEditingRow(row);
    setReportingManagerId(row.reportingManagerId ? String(row.reportingManagerId) : '');
    setAssignedReviewerId(row.assignedReviewerId ? String(row.assignedReviewerId) : '');
    setIsDeptHead(row.departmentHead);
    setIsManager(row.reportingManager);
    setIsReviewer(row.performanceReviewer);
  };

  const handleSaveReassignment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingRow) return;
    setSaving(true);
    try {
      await apiRequest(`/api/leadership/reassign/${editingRow.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          reportingManagerId: reportingManagerId ? Number(reportingManagerId) : null,
          assignedReviewerId: assignedReviewerId ? Number(assignedReviewerId) : null,
          departmentHead: isDeptHead,
          reportingManager: isManager,
          performanceReviewer: isReviewer,
        }),
      });
      onNotify(
        'success',
        'Reporting hierarchy updated',
        `Updated manager and reviewer mapping for ${editingRow.employeeName}.`
      );
      setEditingRow(null);
      onDataChanged();
      await fetchOverview();
    } catch (err) {
      onNotify('error', 'Reassignment failed', err instanceof Error ? err.message : undefined);
    } finally {
      setSaving(false);
    }
  };

  const filteredKeyPeople = useMemo(() => {
    if (!data) return [];
    return data.keyPeople.filter((p) => {
      if (roleFilter === 'DEPT_HEAD') return p.departmentHead;
      if (roleFilter === 'MANAGER') return p.reportingManager;
      if (roleFilter === 'REVIEWER') return p.performanceReviewer;
      return true;
    });
  }, [data, roleFilter]);

  const filteredMatrix = useMemo(() => {
    if (!data) return [];
    const q = search.trim().toLowerCase();
    return data.matrix.filter((row) => {
      if (deptFilter && String(row.departmentId) !== deptFilter) return false;
      if (!q) return true;
      return (
        row.employeeName.toLowerCase().includes(q) ||
        row.employeeCode.toLowerCase().includes(q) ||
        row.designation.toLowerCase().includes(q) ||
        row.departmentName.toLowerCase().includes(q) ||
        (row.reportingManagerName?.toLowerCase().includes(q) ?? false) ||
        (row.assignedReviewerName?.toLowerCase().includes(q) ?? false) ||
        (row.departmentHeadName?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [data, search, deptFilter]);

  const orgTreeRoots = useMemo(() => {
    if (!data) return [];
    return buildOrgTree(data.matrix);
  }, [data]);

  const toggleCollapse = (id: number) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const expandAll = () => setCollapsedIds(new Set());
  const collapseAll = () => {
    if (!data) return;
    setCollapsedIds(
      new Set(data.matrix.filter((m) => m.directReportsCount > 0).map((m) => m.id))
    );
  };

  const activeCandidates = useMemo(() => {
    if (!data) return [];
    return data.matrix.filter((m) => m.employmentStatus !== 'EXITED');
  }, [data]);

  return (
    <div className="space-y-6">
      {/* Top View Mode Toggle */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label="Leadership views"
          className="inline-flex rounded-lg border border-slate-200 bg-white p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'matrix'}
            onClick={() => setViewMode('matrix')}
            className={`inline-flex items-center gap-2 rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              viewMode === 'matrix'
                ? 'bg-slate-900 text-white'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Users className="h-3.5 w-3.5" />
            Key People & Reporting Matrix
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={viewMode === 'tree'}
            onClick={() => setViewMode('tree')}
            className={`inline-flex items-center gap-2 rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              viewMode === 'tree'
                ? 'bg-slate-900 text-white'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <GitFork className="h-3.5 w-3.5" />
            Interactive Org Tree
          </button>
        </div>

        {viewMode === 'tree' && (
          <div className="inline-flex items-center gap-2">
            <button
              type="button"
              onClick={expandAll}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              Expand All
            </button>
            <button
              type="button"
              onClick={collapseAll}
              className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              Collapse All
            </button>
          </div>
        )}
      </div>

      {loading || !data ? (
        <div className="rounded-lg border border-slate-200 bg-white">
          <TableSkeleton rows={6} cols={5} />
        </div>
      ) : viewMode === 'tree' ? (
        /* Interactive Org Tree View */
        <div className="rounded-lg border border-slate-200 bg-slate-50/50 p-5 sm:p-6">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Organizational Reporting Hierarchy
              </h2>
              <p className="text-xs text-slate-500">
                Live SQL self-referencing hierarchy from executive leadership to individual contributors.
              </p>
            </div>
            <span className="font-mono text-xs text-slate-500 tabular-nums">
              {activeCandidates.length} active org nodes
            </span>
          </div>

          {orgTreeRoots.length === 0 ? (
            <EmptyState
              title="No active hierarchy nodes"
              description="Assign reporting managers to visualize the organizational tree."
            />
          ) : (
            <div className="space-y-4">
              {orgTreeRoots.map((root) => (
                <OrgTreeBranch
                  key={root.member.id}
                  node={root}
                  depth={0}
                  collapsedIds={collapsedIds}
                  canEdit={isHrAdmin}
                  onToggleCollapse={toggleCollapse}
                  onReassign={openReassignModal}
                />
              ))}
            </div>
          )}
        </div>
      ) : (
        <>
          {/* Section 1: Key People Directory Cards */}
          <section aria-labelledby="key-people-heading" className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 id="key-people-heading" className="text-base font-semibold text-slate-900">
                  Key People Directory
                </h2>
                <p className="text-xs text-slate-500">
                  Department Heads, Reporting Managers, and designated Performance Reviewers.
                </p>
              </div>

              <div className="inline-flex flex-wrap items-center gap-1.5 rounded-lg border border-slate-200 bg-white p-1">
                {(
                  [
                    ['ALL', 'All Leaders'],
                    ['DEPT_HEAD', 'Department Heads'],
                    ['MANAGER', 'Managers'],
                    ['REVIEWER', 'Reviewers'],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setRoleFilter(key)}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                      roleFilter === key
                        ? 'bg-blue-700 text-white'
                        : 'text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
              {filteredKeyPeople.map((person) => (
                <div
                  key={person.id}
                  className="flex flex-col justify-between rounded-lg border border-slate-200 bg-white p-4"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="font-semibold text-slate-900">{person.employeeName}</p>
                        <p className="text-xs text-slate-500">
                          {person.designation} · {person.departmentName}
                        </p>
                      </div>
                      <span className="font-mono text-xs text-slate-500 whitespace-nowrap">
                        {person.employeeCode} · {person.companyLevel}
                      </span>
                    </div>

                    <div className="mt-3 flex flex-wrap gap-1.5">
                      {person.departmentHead && (
                        <span className="inline-flex items-center gap-1 rounded border border-blue-200 bg-blue-50 px-2 py-0.5 text-[11px] font-medium text-blue-700">
                          <Building2 className="h-3 w-3" />
                          Department Head
                        </span>
                      )}
                      {person.reportingManager && (
                        <span className="inline-flex items-center gap-1 rounded border border-slate-200 bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700">
                          <UserCheck className="h-3 w-3" />
                          Reporting Manager
                        </span>
                      )}
                      {person.performanceReviewer && (
                        <span className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700">
                          <Award className="h-3 w-3" />
                          Performance Reviewer
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3">
                    <div className="flex items-center gap-4 text-xs">
                      <div>
                        <span className="text-slate-500">Direct Reports: </span>
                        <span className="font-mono font-semibold text-slate-900 tabular-nums">
                          {person.directReportsCount}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500">Reviewees: </span>
                        <span className="font-mono font-semibold text-slate-900 tabular-nums">
                          {person.assignedRevieweesCount}
                        </span>
                      </div>
                    </div>

                    {isHrAdmin && (
                      <button
                        type="button"
                        onClick={() => openReassignModal(person)}
                        className="text-xs font-medium text-blue-700 hover:text-blue-800 whitespace-nowrap"
                      >
                        Edit Roles
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* Section 2: Searchable Reporting Matrix Table */}
          <section aria-labelledby="reporting-matrix-heading" className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white p-4">
              <div className="flex flex-1 flex-wrap items-center gap-3 min-w-[260px]">
                <div className="relative flex-1 min-w-[220px] max-w-md">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    type="search"
                    aria-label="Search reporting matrix by employee, manager, reviewer, or department head"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search employee, manager, reviewer, or dept head..."
                    className="w-full rounded-lg border border-slate-300 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none"
                  />
                </div>

                <select
                  aria-label="Filter reporting matrix by department"
                  value={deptFilter}
                  onChange={(e) => setDeptFilter(e.target.value)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-700 focus:border-blue-600 focus:outline-none"
                >
                  <option value="">All Departments</option>
                  {departments.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </div>

              <span className="text-xs font-medium text-slate-500 tabular-nums whitespace-nowrap">
                {filteredMatrix.length} reporting mappings
              </span>
            </div>

            <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
              <div className="border-b border-slate-200 px-5 py-3.5">
                <h2 id="reporting-matrix-heading" className="text-sm font-semibold text-slate-900">
                  Reporting & Appraisal Matrix
                </h2>
              </div>

              {filteredMatrix.length === 0 ? (
                <EmptyState
                  title="No matching reporting lines"
                  description="Clear the search filter to see all employee reporting relationships."
                  actionLabel="Reset Search"
                  onAction={() => {
                    setSearch('');
                    setDeptFilter('');
                  }}
                />
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                      <tr>
                        <th className="px-4 py-3">Employee</th>
                        <th className="px-4 py-3 whitespace-nowrap">Primary Reporting Manager</th>
                        <th className="px-4 py-3 whitespace-nowrap">Assigned Performance Reviewer</th>
                        <th className="px-4 py-3 whitespace-nowrap">Department Head</th>
                        <th className="px-4 py-3">Status</th>
                        <th className="px-4 py-3 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {filteredMatrix.map((row) => (
                        <tr key={row.id} className="hover:bg-slate-50/70 transition-colors">
                          <td className="px-4 py-3.5">
                            <div className="flex items-center gap-2">
                              <span className="font-mono text-xs text-slate-500">
                                {row.employeeCode}
                              </span>
                              <span className="font-medium text-slate-900">{row.employeeName}</span>
                            </div>
                            <div className="text-xs text-slate-500">
                              {row.designation} · {row.departmentName} (Band {row.companyLevel})
                            </div>
                          </td>
                          <td className="px-4 py-3.5 whitespace-nowrap">
                            {row.reportingManagerName ? (
                              <div>
                                <div className="text-slate-800">{row.reportingManagerName}</div>
                                <div className="font-mono text-[11px] text-slate-400">
                                  {row.reportingManagerCode}
                                </div>
                              </div>
                            ) : (
                              <span className="text-xs text-slate-400">Executive Top-Level</span>
                            )}
                          </td>
                          <td className="px-4 py-3.5 whitespace-nowrap">
                            {row.assignedReviewerName ? (
                              <div>
                                <div className="text-slate-800">{row.assignedReviewerName}</div>
                                <div className="font-mono text-[11px] text-slate-400">
                                  {row.assignedReviewerCode}
                                </div>
                              </div>
                            ) : (
                              <span className="text-xs text-slate-400">Unassigned</span>
                            )}
                          </td>
                          <td className="px-4 py-3.5 text-slate-700 whitespace-nowrap">
                            {row.departmentHeadName ?? (
                              <span className="text-xs text-slate-400">Not Designated</span>
                            )}
                          </td>
                          <td className="px-4 py-3.5">
                            <StatusBadge status={row.employmentStatus} />
                          </td>
                          <td className="px-4 py-3.5 text-right">
                            {isHrAdmin ? (
                              <button
                                type="button"
                                onClick={() => openReassignModal(row)}
                                aria-label={`Reassign manager or reviewer for ${row.employeeName}`}
                                className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                              >
                                <SlidersHorizontal className="h-3.5 w-3.5 text-slate-500" />
                                Reassign Manager / Reviewer
                              </button>
                            ) : (
                              <span className="text-xs text-slate-400">View Only</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </section>
        </>
      )}

      {/* Reassign Manager / Reviewer SlideDrawer */}
      <SlideDrawer
        open={Boolean(editingRow)}
        onClose={() => setEditingRow(null)}
        title={
          editingRow ? `Reassign Hierarchy — ${editingRow.employeeName}` : 'Reassign Hierarchy'
        }
        subtitle={
          editingRow
            ? `${editingRow.employeeCode} · ${editingRow.designation} (${editingRow.departmentName})`
            : undefined
        }
      >
        {editingRow && (
          <form onSubmit={(e) => void handleSaveReassignment(e)} className="space-y-5">
            <div>
              <label
                htmlFor="reassign-manager"
                className="block text-xs font-medium text-slate-700"
              >
                Primary Reporting Manager
              </label>
              <select
                id="reassign-manager"
                value={reportingManagerId}
                onChange={(e) => setReportingManagerId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
              >
                <option value="">None (Executive Top-Level)</option>
                {activeCandidates
                  .filter((c) => c.id !== editingRow.id)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.employeeName} ({c.employeeCode} · {c.designation})
                    </option>
                  ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="reassign-reviewer"
                className="block text-xs font-medium text-slate-700"
              >
                Assigned Performance Reviewer
              </label>
              <select
                id="reassign-reviewer"
                value={assignedReviewerId}
                onChange={(e) => setAssignedReviewerId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-blue-600 focus:outline-none"
              >
                <option value="">Unassigned</option>
                {activeCandidates
                  .filter((c) => c.id !== editingRow.id)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.employeeName} ({c.employeeCode} · {c.designation})
                    </option>
                  ))}
              </select>
              <p className="mt-1 text-xs text-slate-500">
                Updates SQL leadership mapping and active (non-finalized) performance reviews immediately.
              </p>
            </div>

            <div className="space-y-2.5 rounded-lg border border-slate-200 bg-slate-50 p-4">
              <p className="text-xs font-semibold text-slate-800">
                Leadership Designations for {editingRow.employeeName}
              </p>

              <label className="flex items-center gap-2.5 text-sm text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isDeptHead}
                  onChange={(e) => setIsDeptHead(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-blue-700"
                />
                <span>Department Head ({editingRow.departmentName})</span>
              </label>

              <label className="flex items-center gap-2.5 text-sm text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isManager}
                  onChange={(e) => setIsManager(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-blue-700"
                />
                <span>Reporting Manager</span>
              </label>

              <label className="flex items-center gap-2.5 text-sm text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isReviewer}
                  onChange={(e) => setIsReviewer(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 text-blue-700"
                />
                <span>Designated Performance Reviewer</span>
              </label>
            </div>

            <div className="flex items-center justify-end gap-3 border-t border-slate-200 pt-4">
              <button
                type="button"
                onClick={() => setEditingRow(null)}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800 disabled:opacity-50"
              >
                {saving ? 'Updating...' : 'Save Hierarchy Mapping'}
              </button>
            </div>
          </form>
        )}
      </SlideDrawer>
    </div>
  );
}
