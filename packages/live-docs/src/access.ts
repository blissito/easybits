// Acceso general de un documento (como «Acceso general» de Google Docs). Sólo afecta a las ligas
// anónimas: las invitaciones personales y el dueño (admin) entran siempre con su rol.

export type Access = "invited" | "view" | "edit";
export type Role = "admin" | "edit" | "view";

export const ACCESS: readonly Access[] = ["invited", "view", "edit"];
export const isAccess = (v: unknown): v is Access => ACCESS.includes(v as Access);

/** Rol con el que entra un ticket; `null` = esta liga ya no da acceso. */
export function effectiveRole(role: Role, via: string | undefined, access: Access): Role | null {
  if (role === "admin" || via === "personal") return role;
  if (access === "invited") return null;
  if (access === "view") return "view";
  return role;
}

/** ¿Pedir una liga de este rol exige abrir el acceso general? */
export function accessFor(current: Access, wanted: "edit" | "view"): Access {
  return ACCESS.indexOf(wanted) > ACCESS.indexOf(current) ? wanted : current;
}
