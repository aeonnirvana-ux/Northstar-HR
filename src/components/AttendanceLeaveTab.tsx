import React, { useCallback, useEffect, useState } from 'react';
import { Check, XCircle, Clock, CalendarPlus, Ban } from 'lucide-react';
import { apiRequest, formatEnumLabel } from '../lib/api';
import type {
  AttendanceLog,
  AuthUser,
  EmployeeSummary,
  LeaveBalance,
  LeaveRequest,
  LeaveType,
  WorkMode,
} from '../types/hris';
import { EmptyState, SlideDrawer, StatusBadge, TableSkeleton } from './ui';

interface AttendanceLeaveTabProps {
  currentUser: AuthUser;
  allEmployees: EmployeeSummary[];
  openActionSignal: number;
  onNotify: (type: 'success' | 'error' | 'info', title: string, description?: string) => void;
}

type SubTab = 'attendance' | 'requests' | 'balances';

export function AttendanceLeaveTab({
  currentUser,
  allEmployees,
  openActionSignal,
  onNotify,
}: AttendanceLeaveTabProps) {
  const isEmployee = currentUser.role === 'EMPLOYEE';
  const isHrAdmin = currentUser.role === 'SUPER_ADMIN' || currentUser.role === 'HR_MANAGER';
  const canReviewLeaves = currentUser.role !== 'EMPLOYEE';
  const [subTab, setSubTab] = useState<SubTab>('attendance');
  const [attendanceLogs, setAttendanceLogs] = useState<AttendanceLog[]>([]);
  const [leaveRequests, setLeaveRequests] = useState<LeaveRequest[]>([]);
  const [leaveBalances, setLeaveBalances] = useState<LeaveBalance[]>([]);
  const [loading, setLoading] = useState(true);

  const [dateFilter, setDateFilter] = useState('2026-12-03');
  const [workModeFilter, setWorkModeFilter] = useState('');

  // Log Attendance Drawer
  const [attDrawerOpen, setAttDrawerOpen] = useState(false);
  const [attEmployeeId, setAttEmployeeId] = useState('');
  const [attDate, setAttDate] = useState('2026-12-03');
  const [attCheckIn, setAttCheckIn] = useState('09:00');
  const [attCheckOut, setAttCheckOut] = useState('17:30');
  const [attMode, setAttMode] = useState<WorkMode>('HYBRID');
  const [attNotes, setAttNotes] = useState('');

  // Submit Leave Request Drawer
  const [leaveDrawerOpen, setLeaveDrawerOpen] = useState(false);
  const [leaveEmployeeId, setLeaveEmployeeId] = useState('');
  const [leaveType, setLeaveType] = useState<LeaveType>('PTO');
  const [leaveStart, setLeaveStart] = useState('2026-12-21');
  const [leaveEnd, setLeaveEnd] = useState('2026-12-22');
  const [leaveReason, setLeaveReason] = useState('');

  // Manager Decision Drawer
  const [decisionTarget, setDecisionTarget] = useState<LeaveRequest | null>(null);
  const [managerRemarks, setManagerRemarks] = useState('');

  const activeEmployees = allEmployees.filter((e) => e.employmentStatus !== 'EXITED');

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const attParams = new URLSearchParams();
      if (dateFilter) attParams.set('date', dateFilter);
      if (workModeFilter) attParams.set('workMode', workModeFilter);

      const [att, reqs, bals] = await Promise.all([
        apiRequest<AttendanceLog[]>(`/api/attendance?${attParams.toString()}`),
        apiRequest<LeaveRequest[]>('/api/leaves/requests'),
        apiRequest<LeaveBalance[]>('/api/leaves/balances'),
      ]);
      setAttendanceLogs(att);
      setLeaveRequests(reqs);
      setLeaveBalances(bals);
    } catch (err) {
      onNotify(
        'error',
        'Failed to load attendance & leave data',
        err instanceof Error ? err.message : undefined
      );
    } finally {
      setLoading(false);
    }
  }, [dateFilter, workModeFilter, onNotify]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const defaultTargetEmployeeId =
    isEmployee && currentUser.employeeId
      ? String(currentUser.employeeId)
      : activeEmployees[0]
      ? String(activeEmployees[0].id)
      : '';

  useEffect(() => {
    if (openActionSignal > 0) {
      if (subTab === 'attendance') {
        setAttEmployeeId(defaultTargetEmployeeId);
        setAttDrawerOpen(true);
      } else {
        setLeaveEmployeeId(defaultTargetEmployeeId);
        setLeaveDrawerOpen(true);
      }
    }
  }, [openActionSignal]);

  const handleLogAttendance = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!attEmployeeId || !attDate) {
      onNotify('error', 'Missing required fields', 'Select an employee and date.');
      return;
    }
    try {
      const res = await apiRequest<{ totalHours: number; status: string }>('/api/attendance', {
        method: 'POST',
        body: JSON.stringify({
          employeeId: Number(attEmployeeId),
          attendanceDate: attDate,
          checkIn: attCheckIn || null,
          checkOut: attCheckOut || null,
          workMode: attMode,
          notes: attNotes.trim() || null,
        }),
      });
      setAttDrawerOpen(false);
      setAttNotes('');
      setDateFilter(attDate);
      onNotify(
        'success',
        'Attendance logged',
        `Recorded ${res.totalHours} hrs (${formatEnumLabel(res.status)}).`
      );
      await loadData();
    } catch (err) {
      onNotify('error', 'Failed to log attendance', err instanceof Error ? err.message : undefined);
    }
  };

  const handleSubmitLeave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!leaveEmployeeId || !leaveReason.trim()) {
      onNotify('error', 'Incomplete leave request', 'Select an employee and enter a reason.');
      return;
    }
    try {
      await apiRequest('/api/leaves/requests', {
        method: 'POST',
        body: JSON.stringify({
          employeeId: Number(leaveEmployeeId),
          leaveType,
          startDate: leaveStart,
          endDate: leaveEnd,
          reason: leaveReason.trim(),
        }),
      });
      setLeaveDrawerOpen(false);
      setLeaveReason('');
      setSubTab('requests');
      onNotify('success', 'Leave request submitted', 'Added to manager approval queue.');
      await loadData();
    } catch (err) {
      onNotify('error', 'Leave request rejected', err instanceof Error ? err.message : undefined);
    }
  };

  const handleDecideLeave = async (status: 'APPROVED' | 'REJECTED') => {
    if (!decisionTarget) return;
    try {
      await apiRequest(`/api/leaves/requests/${decisionTarget.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          status,
          managerRemarks: managerRemarks.trim() || (status === 'APPROVED' ? 'Approved' : 'Declined'),
        }),
      });
      setDecisionTarget(null);
      setManagerRemarks('');
      onNotify(
        'success',
        status === 'APPROVED' ? 'Leave approved' : 'Leave rejected',
        status === 'APPROVED'
          ? `Deducted ${decisionTarget.daysCount} day(s) from ${decisionTarget.employeeName}'s balance.`
          : `Request from ${decisionTarget.employeeName} was rejected.`
      );
      await loadData();
    } catch (err) {
      onNotify('error', 'Decision failed', err instanceof Error ? err.message : undefined);
    }
  };

  const handleCancelLeave = async (req: LeaveRequest) => {
    const label =
      req.status === 'APPROVED'
        ? `Cancel approved leave for ${req.employeeName} and refund ${req.daysCount} day(s) to balance?`
        : `Cancel pending leave request for ${req.employeeName}?`;
    if (!window.confirm(label)) return;
    try {
      const res = await apiRequest<{ status: string; refundedDays: number }>(
        `/api/leaves/requests/${req.id}/cancel`,
        {
          method: 'POST',
          body: JSON.stringify({ reason: 'Cancelled via HRIS portal' }),
        }
      );
      onNotify(
        'success',
        'Leave request cancelled',
        res.refundedDays > 0
          ? `Refunded ${res.refundedDays} day(s) back to ${req.employeeName}'s leave balance.`
          : `Request #${req.id} has been withdrawn.`
      );
      await loadData();
    } catch (err) {
      onNotify('error', 'Cancellation failed', err instanceof Error ? err.message : undefined);
    }
  };

  const pendingLeavesCount = leaveRequests.filter((r) => r.status === 'PENDING').length;

  return (
    <div className="space-y-5">
      {/* Sub-module Segmented Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label="Attendance and leave sections"
          className="inline-flex items-center gap-1 rounded-lg bg-slate-200/70 p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'attendance'}
            onClick={() => setSubTab('attendance')}
            className={`rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              subTab === 'attendance'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Daily Attendance ({attendanceLogs.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'requests'}
            onClick={() => setSubTab('requests')}
            className={`rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              subTab === 'requests'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Leave Approval Queue ({pendingLeavesCount} pending)
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === 'balances'}
            onClick={() => setSubTab('balances')}
            className={`rounded-md px-3.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
              subTab === 'balances'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Leave Balance Ledger
          </button>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setAttEmployeeId(defaultTargetEmployeeId);
              setAttDrawerOpen(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
          >
            <Clock className="h-3.5 w-3.5" />
            Log Check-In/Out
          </button>
          <button
            type="button"
            onClick={() => {
              setLeaveEmployeeId(defaultTargetEmployeeId);
              setLeaveDrawerOpen(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap"
          >
            <CalendarPlus className="h-3.5 w-3.5" />
            New Leave Request
          </button>
        </div>
      </div>

      {/* Sub-tab 1: Daily Attendance Logs */}
      {subTab === 'attendance' && (
        <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-3.5">
            <div className="flex flex-wrap items-center gap-3">
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-600">
                Date
                <input
                  type="date"
                  value={dateFilter}
                  onChange={(e) => setDateFilter(e.target.value)}
                  className="rounded-md border border-slate-300 px-2.5 py-1.5 text-xs text-slate-900"
                />
              </label>
              <select
                aria-label="Filter by work mode"
                value={workModeFilter}
                onChange={(e) => setWorkModeFilter(e.target.value)}
                className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-700"
              >
                <option value="">All Work Modes</option>
                <option value="ONSITE">Onsite</option>
                <option value="REMOTE">Remote</option>
                <option value="HYBRID">Hybrid</option>
              </select>
              {dateFilter && (
                <button
                  type="button"
                  onClick={() => setDateFilter('')}
                  className="text-xs font-medium text-blue-700 hover:underline"
                >
                  Show All Dates
                </button>
              )}
            </div>
          </div>

          {loading ? (
            <TableSkeleton rows={6} cols={6} />
          ) : attendanceLogs.length === 0 ? (
            <EmptyState
              title="No attendance entries for this filter"
              description="Log a daily check-in/check-out timestamp to record attendance."
              actionLabel="Log Attendance"
              onAction={() => setAttDrawerOpen(true)}
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                  <tr>
                    <th className="px-5 py-3">Employee</th>
                    <th className="px-5 py-3">Date</th>
                    <th className="px-5 py-3">Check-In / Out</th>
                    <th className="px-5 py-3">Work Mode</th>
                    <th className="px-5 py-3 text-right">Total Hours</th>
                    <th className="px-5 py-3">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {attendanceLogs.map((row) => (
                    <tr key={row.id} className="hover:bg-slate-50/70">
                      <td className="px-5 py-3.5">
                        <div className="font-medium text-slate-900">{row.employeeName}</div>
                        <div className="text-xs text-slate-500">
                          <span className="font-mono">{row.employeeCode}</span> · {row.departmentName}
                        </div>
                      </td>
                      <td className="px-5 py-3.5 font-mono text-xs text-slate-600 tabular-nums">
                        {row.attendanceDate}
                      </td>
                      <td className="px-5 py-3.5 font-mono text-xs text-slate-700 tabular-nums">
                        {row.checkIn && row.checkOut ? `${row.checkIn} – ${row.checkOut}` : '—'}
                      </td>
                      <td className="px-5 py-3.5">
                        <StatusBadge status={row.workMode} />
                      </td>
                      <td className="px-5 py-3.5 text-right font-mono text-sm font-medium text-slate-900 tabular-nums">
                        {row.totalHours.toFixed(2)}h
                      </td>
                      <td className="px-5 py-3.5">
                        <StatusBadge status={row.status} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Sub-tab 2: Leave Approval Queue */}
      {subTab === 'requests' && (
        <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
          {loading ? (
            <TableSkeleton rows={5} cols={6} />
          ) : leaveRequests.length === 0 ? (
            <EmptyState
              title="No leave requests submitted"
              description="Submitted employee leave requests appear here for manager approval."
              actionLabel="New Leave Request"
              onAction={() => setLeaveDrawerOpen(true)}
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                  <tr>
                    <th className="px-5 py-3">Employee</th>
                    <th className="px-5 py-3">Type & Dates</th>
                    <th className="px-5 py-3 text-right">Days</th>
                    <th className="px-5 py-3">Reason & Remarks</th>
                    <th className="px-5 py-3">Status</th>
                    <th className="px-5 py-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {leaveRequests.map((req) => (
                    <tr key={req.id} className="hover:bg-slate-50/70">
                      <td className="px-5 py-3.5">
                        <div className="font-medium text-slate-900">{req.employeeName}</div>
                        <div className="text-xs text-slate-500">
                          <span className="font-mono">{req.employeeCode}</span> · {req.departmentName}
                        </div>
                      </td>
                      <td className="px-5 py-3.5 whitespace-nowrap">
                        <div className="font-medium text-slate-800">{formatEnumLabel(req.leaveType)} Leave</div>
                        <div className="font-mono text-xs text-slate-500 tabular-nums">
                          {req.startDate} to {req.endDate}
                        </div>
                      </td>
                      <td className="px-5 py-3.5 text-right font-mono font-medium text-slate-900 tabular-nums">
                        {req.daysCount}
                      </td>
                      <td className="px-5 py-3.5 max-w-xs">
                        <p className="text-slate-700">{req.reason}</p>
                        {req.managerRemarks && (
                          <p className="mt-0.5 text-xs text-slate-500">
                            Manager: {req.managerRemarks}
                          </p>
                        )}
                      </td>
                      <td className="px-5 py-3.5">
                        <StatusBadge status={req.status} />
                      </td>
                      <td className="px-5 py-3.5 text-right">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          {req.status === 'PENDING' && canReviewLeaves && (
                            <button
                              type="button"
                              onClick={() => {
                                setDecisionTarget(req);
                                setManagerRemarks('');
                              }}
                              aria-label={`Review leave request from ${req.employeeName}`}
                              className="rounded-md bg-blue-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap"
                            >
                              Review Request
                            </button>
                          )}
                          {((req.status === 'PENDING' &&
                            (isHrAdmin || currentUser.employeeId === req.employeeId)) ||
                            (req.status === 'APPROVED' && isHrAdmin)) && (
                            <button
                              type="button"
                              onClick={() => void handleCancelLeave(req)}
                              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-rose-50 hover:text-rose-700 hover:border-rose-200 whitespace-nowrap"
                            >
                              <Ban className="h-3.5 w-3.5" />
                              {req.status === 'APPROVED' ? 'Cancel & Refund' : 'Cancel'}
                            </button>
                          )}
                          {req.status === 'PENDING' &&
                            !canReviewLeaves &&
                            currentUser.employeeId !== req.employeeId && (
                              <span className="text-xs text-amber-700 font-medium">Awaiting Approval</span>
                            )}
                          {(req.status === 'REJECTED' || req.status === 'CANCELLED') && (
                            <span className="text-xs text-slate-400">
                              {req.status === 'CANCELLED'
                                ? 'Cancelled'
                                : req.reviewerName
                                ? `By ${req.reviewerName}`
                                : 'Processed'}
                            </span>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Sub-tab 3: Leave Balance Ledger */}
      {subTab === 'balances' && (
        <div className="rounded-lg border border-slate-200 bg-white overflow-hidden">
          {loading ? (
            <TableSkeleton rows={6} cols={6} />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                  <tr>
                    <th className="px-5 py-3">Employee</th>
                    <th className="px-5 py-3">Status</th>
                    <th className="px-5 py-3 text-right">PTO</th>
                    <th className="px-5 py-3 text-right">Sick Leave</th>
                    <th className="px-5 py-3 text-right">Floating Holidays</th>
                    <th className="px-5 py-3 text-right">Total Available</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {leaveBalances.map((bal) => (
                    <tr key={bal.id} className="hover:bg-slate-50/70">
                      <td className="px-5 py-3.5">
                        <div className="font-medium text-slate-900">{bal.employeeName}</div>
                        <div className="text-xs text-slate-500">
                          <span className="font-mono">{bal.employeeCode}</span> · {bal.departmentName}
                        </div>
                      </td>
                      <td className="px-5 py-3.5">
                        <StatusBadge status={bal.employmentStatus} />
                      </td>
                      <td className="px-5 py-3.5 text-right font-mono tabular-nums text-slate-700">
                        {bal.ptoLeave}d
                      </td>
                      <td className="px-5 py-3.5 text-right font-mono tabular-nums text-slate-700">
                        {bal.sickLeave}d
                      </td>
                      <td className="px-5 py-3.5 text-right font-mono tabular-nums text-slate-700">
                        {bal.floatingLeave}d
                      </td>
                      <td className="px-5 py-3.5 text-right font-mono font-semibold tabular-nums text-slate-900">
                        {bal.ptoLeave + bal.sickLeave + bal.floatingLeave}d
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Log Daily Attendance Drawer */}
      <SlideDrawer
        open={attDrawerOpen}
        onClose={() => setAttDrawerOpen(false)}
        title="Log Daily Attendance"
        subtitle="Total hours and attendance status (Present, Late, Half Day, Absent) are computed automatically."
      >
        <form onSubmit={(e) => void handleLogAttendance(e)} className="space-y-4">
          <div>
            <label htmlFor="att-emp" className="block text-xs font-medium text-slate-700">
              Employee *
            </label>
            <select
              id="att-emp"
              disabled={isEmployee}
              value={attEmployeeId}
              onChange={(e) => setAttEmployeeId(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm disabled:bg-slate-100"
            >
              {activeEmployees.map((emp) => (
                <option key={emp.id} value={emp.id}>
                  {emp.firstName} {emp.lastName} ({emp.employeeCode})
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor="att-date" className="block text-xs font-medium text-slate-700">
                Date *
              </label>
              <input
                id="att-date"
                type="date"
                value={attDate}
                onChange={(e) => setAttDate(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label htmlFor="att-mode" className="block text-xs font-medium text-slate-700">
                Work Mode *
              </label>
              <select
                id="att-mode"
                value={attMode}
                onChange={(e) => setAttMode(e.target.value as WorkMode)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
              >
                <option value="ONSITE">Onsite</option>
                <option value="REMOTE">Remote</option>
                <option value="HYBRID">Hybrid</option>
              </select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor="att-in" className="block text-xs font-medium text-slate-700">
                Check-In (HH:MM)
              </label>
              <input
                id="att-in"
                type="time"
                value={attCheckIn}
                onChange={(e) => setAttCheckIn(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
              />
            </div>
            <div>
              <label htmlFor="att-out" className="block text-xs font-medium text-slate-700">
                Check-Out (HH:MM)
              </label>
              <input
                id="att-out"
                type="time"
                value={attCheckOut}
                onChange={(e) => setAttCheckOut(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
              />
            </div>
          </div>
          <div>
            <label htmlFor="att-notes" className="block text-xs font-medium text-slate-700">
              Notes (Optional)
            </label>
            <input
              id="att-notes"
              type="text"
              value={attNotes}
              onChange={(e) => setAttNotes(e.target.value)}
              placeholder="Regular shift"
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div className="flex justify-end gap-3 border-t border-slate-200 pt-4">
            <button
              type="button"
              onClick={() => setAttDrawerOpen(false)}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800"
            >
              Save Log
            </button>
          </div>
        </form>
      </SlideDrawer>

      {/* New Leave Request Drawer */}
      <SlideDrawer
        open={leaveDrawerOpen}
        onClose={() => setLeaveDrawerOpen(false)}
        title="Submit Leave Request"
        subtitle="Weekends & company holidays are excluded automatically, and overlapping requests are prevented."
      >
        <form onSubmit={(e) => void handleSubmitLeave(e)} className="space-y-4">
          <div>
            <label htmlFor="lr-emp" className="block text-xs font-medium text-slate-700">
              Employee *
            </label>
            <select
              id="lr-emp"
              disabled={isEmployee}
              value={leaveEmployeeId}
              onChange={(e) => setLeaveEmployeeId(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm disabled:bg-slate-100"
            >
              {activeEmployees.map((emp) => (
                <option key={emp.id} value={emp.id}>
                  {emp.firstName} {emp.lastName} ({emp.employeeCode})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="lr-type" className="block text-xs font-medium text-slate-700">
              Leave Type *
            </label>
            <select
              id="lr-type"
              value={leaveType}
              onChange={(e) => setLeaveType(e.target.value as LeaveType)}
              className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
            >
              <option value="PTO">PTO (Paid Time Off)</option>
              <option value="SICK">Sick Leave</option>
              <option value="FLOATING">Floating Holiday</option>
              <option value="PARENTAL_FMLA">Parental / FMLA Leave</option>
              <option value="BEREAVEMENT">Bereavement Leave</option>
              <option value="JURY_DUTY">Jury Duty</option>
            </select>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor="lr-start" className="block text-xs font-medium text-slate-700">
                Start Date *
              </label>
              <input
                id="lr-start"
                type="date"
                value={leaveStart}
                onChange={(e) => setLeaveStart(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label htmlFor="lr-end" className="block text-xs font-medium text-slate-700">
                End Date *
              </label>
              <input
                id="lr-end"
                type="date"
                value={leaveEnd}
                onChange={(e) => setLeaveEnd(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
          </div>
          <div>
            <label htmlFor="lr-reason" className="block text-xs font-medium text-slate-700">
              Reason *
            </label>
            <textarea
              id="lr-reason"
              rows={3}
              value={leaveReason}
              onChange={(e) => setLeaveReason(e.target.value)}
              placeholder="Provide brief context for your manager"
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div className="flex justify-end gap-3 border-t border-slate-200 pt-4">
            <button
              type="button"
              onClick={() => setLeaveDrawerOpen(false)}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800"
            >
              Submit Request
            </button>
          </div>
        </form>
      </SlideDrawer>

      {/* Manager Leave Review Drawer */}
      <SlideDrawer
        open={Boolean(decisionTarget)}
        onClose={() => setDecisionTarget(null)}
        title="Review Leave Request"
        subtitle={
          decisionTarget
            ? `${decisionTarget.employeeName} · ${formatEnumLabel(decisionTarget.leaveType)} Leave (${decisionTarget.daysCount} day(s))`
            : undefined
        }
        widthClass="max-w-md"
      >
        {decisionTarget && (
          <div className="space-y-4">
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm space-y-1.5">
              <p className="font-mono text-xs text-slate-600">
                {decisionTarget.startDate} to {decisionTarget.endDate} ({decisionTarget.daysCount} days)
              </p>
              <p className="text-slate-800">{decisionTarget.reason}</p>
            </div>
            <div>
              <label htmlFor="mgr-remarks" className="block text-xs font-medium text-slate-700">
                Manager Remarks
              </label>
              <textarea
                id="mgr-remarks"
                rows={3}
                value={managerRemarks}
                onChange={(e) => setManagerRemarks(e.target.value)}
                placeholder="Add approval or rejection notes..."
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div className="flex items-center justify-end gap-2.5 border-t border-slate-200 pt-4">
              <button
                type="button"
                onClick={() => void handleDecideLeave('REJECTED')}
                className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-white px-4 py-2 text-sm font-medium text-red-700 hover:bg-red-50"
              >
                <XCircle className="h-4 w-4" />
                Reject
              </button>
              <button
                type="button"
                onClick={() => void handleDecideLeave('APPROVED')}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-medium text-white hover:bg-emerald-700"
              >
                <Check className="h-4 w-4" />
                Approve & Deduct
              </button>
            </div>
          </div>
        )}
      </SlideDrawer>
    </div>
  );
}
