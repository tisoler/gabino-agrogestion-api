export const Roles = {
  SYS_ADMIN: "sys-admin",
  ASESOR: "asesor",
  ASESOR_ADMIN: "asesor-admin",
  PRODUCTOR: "productor",
} as const;

export type Role = (typeof Roles)[keyof typeof Roles];

/**
 * Rol asesor a efectos de validaciones: incluye `asesor-admin`, que se
 * comporta como asesor en todo excepto en Variedades (donde actúa como
 * sys-admin: puede crear/editar variedades globales).
 */
export function tieneRolAsesor(roles?: readonly string[] | null): boolean {
  return (
    !!roles?.includes(Roles.ASESOR) || !!roles?.includes(Roles.ASESOR_ADMIN)
  );
}

export function esAsesorAdmin(user: any): boolean {
  return !!user?.roles?.includes(Roles.ASESOR_ADMIN);
}

export function esSysAdmin(user: any): boolean {
  return !!user?.roles?.includes(Roles.SYS_ADMIN);
}

/**
 * idRol por defecto para usuarios nuevos (roles/{id}.nombre en Firestore).
 * El FE pide al BE crear el doc del usuario al registrarse con este rol.
 * Debe escribirse como STRING: los doc-id de roles son string y un número
 * en el doc del usuario rompe las comparaciones.
 */
export const ID_ROL_PREDETERMINADO = "4";
