import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import type { AdminUser, AdminUserListResponse, DepartmentSummary, Role } from "@stajz/contracts";
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Input } from "@stajz/ui";
import { requestJson } from "./api.js";
import { ErrorNotice, selectClassName, StatusBadge, StatusNotice, SuccessNotice } from "./components.js";
import { roleLabel } from "./labels.js";

export function AdminUsersPanel({
  csrfToken,
  currentUserId,
  departments,
}: {
  csrfToken: string | null;
  currentUserId: string;
  departments: DepartmentSummary[];
}) {
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [isConflict, setIsConflict] = useState(false);
  const [feedback, setFeedback] = useState("");

  // Yeni hesap formu
  const [displayName, setDisplayName] = useState("");
  const [accountHandle, setAccountHandle] = useState("");
  const [newRole, setNewRole] = useState<Role>("student");
  const [newDeptId, setNewDeptId] = useState(departments[0]?.id ?? "");
  const [studentNumber, setStudentNumber] = useState("");
  const [contactEmail, setContactEmail] = useState("");
  const [submitting, setSubmitting] = useState(false);

  // Düzenleme formu
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editRole, setEditRole] = useState<Role>("student");
  const [editDeptId, setEditDeptId] = useState("");
  const [editActive, setEditActive] = useState(true);
  const [editVersion, setEditVersion] = useState(1);

  useEffect(() => {
    if (newDeptId.length === 0 && departments[0] !== undefined) {
      setNewDeptId(departments[0].id);
    }
  }, [departments, newDeptId]);

  const loadUsers = useCallback(async () => {
    setLoading(true);
    setError("");
    setIsConflict(false);
    const result = await requestJson<AdminUserListResponse>("/api/v1/admin/users?limit=100", { noStore: true });
    if (!result.ok) {
      setError(result.message);
      setIsConflict(result.isConflict);
      setLoading(false);
      return;
    }
    setUsers(result.data.items);
    setLoading(false);
  }, []);

  useEffect(() => {
    void loadUsers();
  }, [loadUsers]);

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError("");
    setIsConflict(false);
    setFeedback("");

    const assignedDepartmentIds = newRole === "commission" && newDeptId ? [newDeptId] : [];
    const departmentId = newRole === "student" && newDeptId ? newDeptId : null;
    const result = await requestJson<AdminUser>("/api/v1/admin/users", {
      method: "POST",
      csrfToken,
      body: {
        displayName,
        accountHandle,
        roles: [newRole],
        assignedDepartmentIds,
        ...(newRole === "student" ? { departmentId } : {}),
        ...(newRole === "student" ? { studentNumber, contactEmail } : {}),
        isSynthetic: true,
      },
    });
    setSubmitting(false);
    if (!result.ok) {
      setError(result.message);
      setIsConflict(result.isConflict);
      return;
    }
    setDisplayName("");
    setAccountHandle("");
    setStudentNumber("");
    setContactEmail("");
    setFeedback("Yeni demo hesabı eklendi.");
    await loadUsers();
  }

  function startEdit(user: AdminUser) {
    setEditingId(user.id);
    const primaryRole = user.roles[0] ?? "student";
    setEditRole(primaryRole);
    setEditDeptId(user.assignedDepartmentIds[0] ?? user.departmentId ?? departments[0]?.id ?? "");
    setEditActive(user.active);
    setEditVersion(user.version);
    setError("");
    setIsConflict(false);
    setFeedback("");
  }

  async function handleUpdate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (editingId === null) return;
    setSubmitting(true);
    setError("");
    setIsConflict(false);
    setFeedback("");

    const assignedDepartmentIds = editRole === "commission" && editDeptId ? [editDeptId] : [];
    const departmentId = editRole === "student" && editDeptId ? editDeptId : null;
    const result = await requestJson<AdminUser>(`/api/v1/admin/users/${encodeURIComponent(editingId)}/roles`, {
      method: "PATCH",
      csrfToken,
      body: {
        roles: [editRole],
        assignedDepartmentIds,
        ...(editRole === "student" ? { departmentId } : {}),
        active: editActive,
        expectedVersion: editVersion,
      },
    });
    setSubmitting(false);
    if (!result.ok) {
      setError(result.message);
      setIsConflict(result.isConflict);
      return;
    }
    setEditingId(null);
    setFeedback("Kullanıcı yetkileri güncellendi.");
    await loadUsers();
  }

  const departmentName = (id: string | null) =>
    id === null ? "Tüm sistem" : departments.find((item) => item.id === id)?.name ?? "Bölüm";

  return (
    <div className="space-y-6">
      {error && <ErrorNotice message={error} isConflict={isConflict} onReload={() => { setEditingId(null); void loadUsers(); }} />}
      {feedback && <SuccessNotice message={feedback} />}

      <Card className="p-5">
        <CardHeader>
          <CardTitle className="text-lg">Yeni demo hesabı ekle</CardTitle>
          <CardDescription>Yalnızca kurgusal deneme hesapları oluşturulur.</CardDescription>
        </CardHeader>
        <CardContent>
          <form className="space-y-4" onSubmit={(event) => { void handleCreate(event); }}>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label htmlFor="user-new-name" className="text-sm font-semibold">Görünen ad</label>
                <Input id="user-new-name" value={displayName} onChange={(e) => setDisplayName(e.target.value)} placeholder="Örn. Komisyon Üyesi C" required />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="user-new-handle" className="text-sm font-semibold">Kısa hesap adı</label>
                <Input id="user-new-handle" value={accountHandle} onChange={(e) => setAccountHandle(e.target.value)} placeholder="Örn. komisyon-c" pattern="^[a-z0-9-]+$" required />
              </div>
              <div className="space-y-1.5">
                <label htmlFor="user-new-role" className="text-sm font-semibold">Rol</label>
                <select id="user-new-role" value={newRole} onChange={(e) => setNewRole(e.target.value as Role)} className={selectClassName}>
                  <option value="student">Öğrenci</option>
                  <option value="commission">Komisyon</option>
                  <option value="admin">Yönetici</option>
                </select>
              </div>
              {newRole !== "admin" && (
                <div className="space-y-1.5">
                  <label htmlFor="user-new-dept" className="text-sm font-semibold">Bölüm</label>
                  <select id="user-new-dept" value={newDeptId} onChange={(e) => setNewDeptId(e.target.value)} className={selectClassName} required>
                    {departments.map((department) => (
                      <option key={department.id} value={department.id}>{department.name}</option>
                    ))}
                  </select>
                </div>
              )}
              {newRole === "student" && (
                <>
                  <div className="space-y-1.5">
                    <label htmlFor="user-new-student-number" className="text-sm font-semibold">Öğrenci numarası</label>
                    <Input id="user-new-student-number" value={studentNumber} onChange={(e) => setStudentNumber(e.target.value)} maxLength={80} required />
                  </div>
                  <div className="space-y-1.5">
                    <label htmlFor="user-new-contact-email" className="text-sm font-semibold">İletişim e-postası</label>
                    <Input id="user-new-contact-email" type="email" value={contactEmail} onChange={(e) => setContactEmail(e.target.value)} maxLength={254} required />
                  </div>
                </>
              )}
            </div>
            <div>
              <Button type="submit" disabled={submitting}>{submitting ? "Ekleniyor…" : "Hesap oluştur"}</Button>
            </div>
          </form>
        </CardContent>
      </Card>

      {loading ? (
        <StatusNotice message="Kullanıcılar yükleniyor…" />
      ) : users.length === 0 ? (
        <StatusNotice message="Kayıtlı kullanıcı bulunamadı." />
      ) : (
        <div className="space-y-3">
          {users.map((user) => (
            <Card key={user.id} className="p-5">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="text-base font-semibold break-words">{user.displayName}</h3>
                    <StatusBadge tone={user.active ? "success" : "danger"}>{user.active ? "Etkin" : "Pasif"}</StatusBadge>
                    {user.roles.map((role) => (
                      <StatusBadge key={role}>{roleLabel(role)}</StatusBadge>
                    ))}
                  </div>
                  <p className="text-sm text-muted-foreground break-words">
                    Hesap: {user.accountHandle} · Kapsam:{" "}
                    {user.assignments.map((item) => `${roleLabel(item.role)} (${departmentName(item.departmentId)})`).join(", ") || "Atama yok"}
                  </p>
                </div>
                {editingId !== user.id && (
                  <Button variant="outline" size="sm" onClick={() => startEdit(user)} className="shrink-0">
                    Yetki düzenle
                  </Button>
                )}
              </div>

              {editingId === user.id && (
                <form className="mt-4 space-y-4 border-t border-border pt-4" onSubmit={(event) => { void handleUpdate(event); }}>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                    <div className="space-y-1.5">
                      <label htmlFor={`edit-role-${user.id}`} className="text-sm font-semibold">Rol</label>
                      <select id={`edit-role-${user.id}`} value={editRole} onChange={(e) => setEditRole(e.target.value as Role)} className={selectClassName}>
                        <option value="student">Öğrenci</option>
                        <option value="commission">Komisyon</option>
                        <option value="admin">Yönetici</option>
                      </select>
                    </div>
                    {editRole !== "admin" && (
                      <div className="space-y-1.5">
                        <label htmlFor={`edit-dept-${user.id}`} className="text-sm font-semibold">Bölüm</label>
                        <select id={`edit-dept-${user.id}`} value={editDeptId} onChange={(e) => setEditDeptId(e.target.value)} className={selectClassName} required>
                          {departments.map((department) => (
                            <option key={department.id} value={department.id}>{department.name}</option>
                          ))}
                        </select>
                      </div>
                    )}
                    <div className="flex items-end">
                      <label className="inline-flex min-h-11 items-center gap-2 text-sm font-medium">
                        <input
                          type="checkbox"
                          className="size-4"
                          checked={editActive}
                          disabled={user.id === currentUserId}
                          onChange={(e) => setEditActive(e.target.checked)}
                        />
                        Hesap etkin
                      </label>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Button type="submit" disabled={submitting}>{submitting ? "Kaydediliyor…" : "Kaydet"}</Button>
                    <Button variant="outline" onClick={() => setEditingId(null)}>Vazgeç</Button>
                  </div>
                </form>
              )}
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
