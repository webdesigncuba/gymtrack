import type { SupabaseClient } from "@supabase/supabase-js";
import type { Almacen } from "@/lib/almacen";
import { esComida, type BackendComidas } from "@/lib/alimentos";
import { esAlimento, type BackendAlimentos } from "@/lib/alimentosCustom";
import { esPerfil, normalizarPerfil, type BackendPerfil } from "@/lib/perfil";
import type { BackendPlantillas, Plantilla } from "@/lib/plantillas";
import type { Alimento, Comida, Perfil, Sesion } from "@/lib/tipos";

// Implementación de `Almacen` contra Supabase (una sesión por usuario y día).
// Estrategia simple y predecible: guardar reemplaza todas las sesiones del
// usuario (igual que la restauración del respaldo).
// Los fallos se lanzan, nunca se disfrazan de "no hay datos": si `cargar`
// devolviera [] al fallar, la app guardaría esa lista vacía y borraría todo.

/**
 * Guardado seguro que reemplaza el contenido de una tabla: primero sube lo
 * nuevo (upsert) y después borra lo que sobra. Así, si la red falla a mitad,
 * nunca se pierden datos (con "borrar y luego insertar" un fallo en el
 * insert dejaba la tabla vacía).
 */
async function guardarReemplazando(
  supabase: SupabaseClient,
  tabla: string,
  userId: string,
  filas: Record<string, unknown>[],
  idsNuevos: string[]
): Promise<void> {
  if (filas.length > 0) {
    const subido = await supabase.from(tabla).upsert(filas);
    if (subido.error) {
      throw new Error(`No se pudo guardar en la tabla ${tabla}: ${subido.error.message}`);
    }
  }
  // Lo que sobra: filas del usuario cuyo id no está en la lista nueva.
  // Los ids de texto van entrecomillados y con `"` escapada, como espera
  // PostgREST en las listas.
  let consulta = supabase.from(tabla).delete();
  if (idsNuevos.length > 0) {
    const lista = `(${idsNuevos.map((id) => `"${id.replace(/"/g, '""')}"`).join(",")})`;
    consulta = consulta.not("id", "in", lista);
  }
  const borrado = await consulta.eq("user_id", userId);
  if (borrado.error) {
    throw new Error(
      `No se pudieron borrar filas sobrantes de ${tabla}: ${borrado.error.message}`
    );
  }
}

/** Fila de la tabla `sesiones` tal como la devuelve Supabase. */
interface FilaSesion {
  id: unknown;
  fecha: unknown;
  creada_en: unknown;
  ejercicios: unknown;
}

/** Convierte una tanda leída en { reps, peso } de texto. */
function aTanda(tanda: unknown): { reps: string; peso: string } {
  const t = (typeof tanda === "object" && tanda !== null ? tanda : {}) as Record<
    string,
    unknown
  >;
  return {
    reps: typeof t.reps === "string" ? t.reps : "",
    peso: typeof t.peso === "string" ? t.peso : "",
  };
}

/** Convierte una fila en sesión válida, o null si no sirve. */
function aSesion(fila: FilaSesion): Sesion | null {
  if (typeof fila.id !== "string" || typeof fila.fecha !== "string") return null;
  if (!Array.isArray(fila.ejercicios)) return null;
  const creadaEn = typeof fila.creada_en === "number" ? fila.creada_en : Date.now();
  const ejercicios = fila.ejercicios
    .filter(
      (e): e is { nombre: unknown; tandas: unknown; observaciones?: unknown } =>
        typeof e === "object" && e !== null
    )
    .filter((e) => typeof e.nombre === "string" && Array.isArray(e.tandas))
    .map((e) => ({
      nombre: e.nombre as string,
      // La observación es opcional y vive en el jsonb: la pasamos si viene.
      ...(typeof e.observaciones === "string" && e.observaciones.trim() !== ""
        ? { observaciones: e.observaciones }
        : {}),
      tandas: (e.tandas as unknown[]).map(aTanda),
    }));
  return { id: fila.id, fecha: fila.fecha, creadaEn, ejercicios };
}

/** Crea el almacén en la nube para un usuario. */
export function almacenNube(
  supabase: SupabaseClient,
  userId: string
): Almacen {
  return {
    cargar: async () => {
      const { data, error } = await supabase
        .from("sesiones")
        .select("id, fecha, creada_en, ejercicios")
        .eq("user_id", userId);
      if (error) {
        throw new Error(`No se pudieron cargar las sesiones de la nube: ${error.message}`);
      }
      const sesiones: Sesion[] = [];
      for (const fila of (data ?? []) as FilaSesion[]) {
        const sesion = aSesion(fila);
        if (sesion) sesiones.push(sesion);
      }
      return sesiones;
    },
    guardar: async (sesiones: Sesion[]) => {
      const filas = sesiones.map((s) => ({
        id: s.id,
        user_id: userId,
        fecha: s.fecha,
        creada_en: s.creadaEn,
        ejercicios: s.ejercicios,
      }));
      await guardarReemplazando(
        supabase,
        "sesiones",
        userId,
        filas,
        sesiones.map((s) => s.id)
      );
    },
  };
}

/** Fila de la tabla `plantillas` tal como la devuelve Supabase. */
interface FilaPlantilla {
  id: unknown;
  nombre: unknown;
  creada_en: unknown;
  ejercicios: unknown;
}

/** Convierte una fila en plantilla válida, o null si no sirve. */
function aPlantilla(fila: FilaPlantilla): Plantilla | null {
  if (typeof fila.id !== "string" || typeof fila.nombre !== "string") return null;
  if (!Array.isArray(fila.ejercicios)) return null;
  const creadaEn = typeof fila.creada_en === "number" ? fila.creada_en : Date.now();
  const ejercicios = fila.ejercicios
    .filter(
      (e): e is { nombre: unknown; tandas: unknown } =>
        typeof e === "object" && e !== null
    )
    .filter((e) => typeof e.nombre === "string" && typeof e.tandas === "number")
    .map((e) => ({ nombre: e.nombre as string, tandas: e.tandas as number }));
  return { id: fila.id, nombre: fila.nombre, creadaEn, ejercicios };
}

/** Fuente de plantillas en la nube para un usuario. */
export function backendNubePlantillas(
  supabase: SupabaseClient,
  userId: string
): BackendPlantillas {
  return {
    cargar: async () => {
      const { data, error } = await supabase
        .from("plantillas")
        .select("id, nombre, creada_en, ejercicios")
        .eq("user_id", userId);
      if (error) {
        throw new Error(`No se pudieron cargar las plantillas de la nube: ${error.message}`);
      }
      const plantillas: Plantilla[] = [];
      for (const fila of (data ?? []) as FilaPlantilla[]) {
        const plantilla = aPlantilla(fila);
        if (plantilla) plantillas.push(plantilla);
      }
      return plantillas;
    },
    guardar: async (plantillas: Plantilla[]) => {
      const filas = plantillas.map((p) => ({
        id: p.id,
        user_id: userId,
        nombre: p.nombre,
        creada_en: p.creadaEn,
        ejercicios: p.ejercicios,
      }));
      await guardarReemplazando(
        supabase,
        "plantillas",
        userId,
        filas,
        plantillas.map((p) => p.id)
      );
    },
  };
}

/** Fila de la tabla `comidas` tal como la devuelve Supabase. */
interface FilaComida {
  id: unknown;
  fecha: unknown;
  nombre: unknown;
  gramos: unknown;
  kcal: unknown;
  carbos: unknown;
  proteinas: unknown;
  grasas: unknown;
  creada_en: unknown;
}

/** Convierte una fila en comida válida, o null si no sirve. */
function aComida(fila: FilaComida): Comida | null {
  const comida = {
    id: fila.id,
    fecha: fila.fecha,
    nombre: fila.nombre,
    gramos: fila.gramos,
    kcal: fila.kcal,
    carbos: fila.carbos,
    proteinas: fila.proteinas,
    grasas: fila.grasas,
    creadaEn: typeof fila.creada_en === "number" ? fila.creada_en : Date.now(),
  };
  return esComida(comida) ? comida : null;
}

/** Fuente de comidas en la nube para un usuario (una cuenta solo ve lo suyo). */
export function backendNubeComidas(
  supabase: SupabaseClient,
  userId: string
): BackendComidas {
  return {
    cargar: async () => {
      const { data, error } = await supabase
        .from("comidas")
        .select("id, fecha, nombre, gramos, kcal, carbos, proteinas, grasas, creada_en")
        .eq("user_id", userId);
      if (error) {
        throw new Error(`No se pudieron cargar las comidas de la nube: ${error.message}`);
      }
      const comidas: Comida[] = [];
      for (const fila of (data ?? []) as FilaComida[]) {
        const comida = aComida(fila);
        if (comida) comidas.push(comida);
      }
      return comidas;
    },
    guardar: async (comidas: Comida[]) => {
      const filas = comidas.map((c) => ({
        id: c.id,
        user_id: userId,
        fecha: c.fecha,
        nombre: c.nombre,
        gramos: c.gramos,
        kcal: c.kcal,
        carbos: c.carbos,
        proteinas: c.proteinas,
        grasas: c.grasas,
        creada_en: c.creadaEn,
      }));
      await guardarReemplazando(
        supabase,
        "comidas",
        userId,
        filas,
        comidas.map((c) => c.id)
      );
    },
  };
}

/** Fila de la tabla `perfiles` tal como la devuelve Supabase. */
interface FilaPerfil {
  edad_anos: unknown;
  estatura_cm: unknown;
  peso_kg: unknown;
  sexo: unknown;
  actividad: unknown;
  objetivo: unknown;
}

/** Fila de la tabla `alimentos_custom` tal como la devuelve Supabase. */
interface FilaAlimentoCustom {
  id: unknown;
  nombre: unknown;
  kcal: unknown;
  carbos: unknown;
  proteinas: unknown;
  grasas: unknown;
  alias: unknown;
}

/** Fuente de alimentos personalizados en la nube (una cuenta solo ve lo suyo). */
export function backendNubeAlimentos(
  supabase: SupabaseClient,
  userId: string
): BackendAlimentos {
  return {
    cargar: async () => {
      const { data, error } = await supabase
        .from("alimentos_custom")
        .select("id, nombre, kcal, carbos, proteinas, grasas, alias")
        .eq("user_id", userId);
      if (error) {
        throw new Error(`No se pudieron cargar los alimentos de la nube: ${error.message}`);
      }
      const alimentos: Alimento[] = [];
      for (const fila of (data ?? []) as FilaAlimentoCustom[]) {
        const alimento: Alimento = {
          nombre: typeof fila.nombre === "string" ? fila.nombre : "",
          kcal: typeof fila.kcal === "number" ? fila.kcal : Number.NaN,
          carbos: typeof fila.carbos === "number" ? fila.carbos : Number.NaN,
          proteinas: typeof fila.proteinas === "number" ? fila.proteinas : Number.NaN,
          grasas: typeof fila.grasas === "number" ? fila.grasas : Number.NaN,
          ...(Array.isArray(fila.alias)
            ? { alias: (fila.alias as unknown[]).filter((x): x is string => typeof x === "string") }
            : {}),
        };
        if (esAlimento(alimento)) alimentos.push(alimento);
      }
      return alimentos;
    },
    guardar: async (alimentos: Alimento[]) => {
      const filas = alimentos.map((a) => ({
        id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7) + "-" + a.nombre.slice(0, 12),
        user_id: userId,
        nombre: a.nombre,
        kcal: a.kcal,
        carbos: a.carbos,
        proteinas: a.proteinas,
        grasas: a.grasas,
        alias: a.alias ?? [],
      }));
      // Ojo: el id se genera al subir (los alimentos no lo traen), así que
      // para borrar "lo que sobra" usamos los ids que acaban de crearse.
      await guardarReemplazando(
        supabase,
        "alimentos_custom",
        userId,
        filas,
        filas.map((f) => String(f.id))
      );
    },
  };
}

/** Fuente de perfil en la nube para un usuario (uno por cuenta). */
export function backendNubePerfil(
  supabase: SupabaseClient,
  userId: string
): BackendPerfil {
  return {
    cargar: async () => {
      const { data, error } = await supabase
        .from("perfiles")
        .select("edad_anos, estatura_cm, peso_kg, sexo, actividad, objetivo")
        .eq("user_id", userId)
        .maybeSingle();
      if (error) {
        throw new Error(`No se pudo cargar el perfil de la nube: ${error.message}`);
      }
      if (!data) return null;
      const fila = data as FilaPerfil;
      const perfil: Perfil = {
        edadAnos: typeof fila.edad_anos === "number" ? fila.edad_anos : null,
        estaturaCm: typeof fila.estatura_cm === "number" ? fila.estatura_cm : null,
        pesoKg: typeof fila.peso_kg === "number" ? fila.peso_kg : null,
        sexo: typeof fila.sexo === "string" ? (fila.sexo as Perfil["sexo"]) : null,
        actividad:
          typeof fila.actividad === "string" ? (fila.actividad as Perfil["actividad"]) : null,
        objetivo:
          typeof fila.objetivo === "string" ? (fila.objetivo as Perfil["objetivo"]) : null,
      };
      return esPerfil(perfil) ? normalizarPerfil(perfil) : null;
    },
    guardar: async (perfil: Perfil) => {
      const fila = {
        user_id: userId,
        edad_anos: perfil.edadAnos,
        estatura_cm: perfil.estaturaCm,
        peso_kg: perfil.pesoKg,
        sexo: perfil.sexo,
        actividad: perfil.actividad,
        objetivo: perfil.objetivo,
        actualizada_en: Date.now(),
      };
      const guardado = await supabase.from("perfiles").upsert(fila);
      if (guardado.error) {
        throw new Error(`No se pudo guardar el perfil en la nube: ${guardado.error.message}`);
      }
    },
  };
}
