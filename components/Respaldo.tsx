"use client";

import { useRef, useState } from "react";
import { hoyISO } from "@/lib/fechas";
import {
  backendLocalComidas,
  type BackendComidas,
} from "@/lib/alimentos";
import {
  backendLocalAlimentos,
  type BackendAlimentos,
} from "@/lib/alimentosCustom";
import { backendLocalPerfil, type BackendPerfil } from "@/lib/perfil";
import {
  backendLocalPlantillas,
  type BackendPlantillas,
  type Plantilla,
} from "@/lib/plantillas";
import { construirRespaldo, leerRespaldo } from "@/lib/respaldo";
import type { Alimento, Comida, Perfil, Sesion } from "@/lib/tipos";

interface Props {
  sesiones: Sesion[];
  onImportar: (sesiones: Sesion[]) => void;
  onImportarPlantillas: () => void;
  backendPlantillas?: BackendPlantillas;
  usuarioEmail?: string | null;
  comidas?: Comida[];
  backendComidas?: BackendComidas;
  onImportarComidas?: (comidas: Comida[]) => void;
  perfil?: Perfil | null;
  backendPerfil?: BackendPerfil;
  onImportarPerfil?: (perfil: Perfil | null) => void;
  backendAlimentos?: BackendAlimentos;
  onImportarAlimentos?: () => void;
}

/**
 * Respaldo en un solo JSON versionado: { version: 4, sesiones, plantillas, comidas, perfil, alimentosCustom }.
 * - Descargar: guarda sesiones, plantillas, comidas, perfil y mis alimentos en un archivo.
 * - Restaurar: valida cada clave por separado y reemplaza (con confirmación).
 * Los respaldos v3/v2/v1 (sin alimentos) se leen igual: solo no tocan mis alimentos.
 */
export default function Respaldo({
  sesiones,
  onImportar,
  onImportarPlantillas,
  backendPlantillas = backendLocalPlantillas,
  usuarioEmail = null,
  comidas = [],
  backendComidas = backendLocalComidas,
  onImportarComidas = () => {},
  perfil = null,
  backendPerfil = backendLocalPerfil,
  onImportarPerfil = () => {},
  backendAlimentos = backendLocalAlimentos,
  onImportarAlimentos = () => {},
}: Props) {
  const [mensaje, setMensaje] = useState("");
  const [esError, setEsError] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  // Botón secundario en acero (misma apariencia que `.boton-secundario`).
  const boton =
    "min-h-11 cursor-pointer rounded-[10px] border border-borde bg-transparent px-3.5 py-2.5 text-[0.95rem] font-semibold text-texto transition-colors hover:bg-interior";

  function avisar(texto: string, error: boolean): void {
    setMensaje(texto);
    setEsError(error);
  }

  async function descargar(): Promise<void> {
    let plantillas: Plantilla[];
    let comidasTotales: Comida[];
    let perfilTotal: Perfil | null;
    let alimentosGuardados: Alimento[];
    try {
      plantillas = await backendPlantillas.cargar();
      // Si el diario ya trae las comidas o el perfil en memoria, esos mandan.
      comidasTotales = comidas.length > 0 ? comidas : await backendComidas.cargar();
      perfilTotal = perfil ?? (await backendPerfil.cargar());
      alimentosGuardados = await backendAlimentos.cargar();
    } catch (error) {
      // Mejor sin archivo que con un respaldo incompleto que parece bueno.
      console.warn("No se pudo leer todo para el respaldo:", error);
      avisar("No se pudieron leer todos tus datos, así que no se ha descargado nada. Comprueba tu conexión e inténtalo de nuevo.", true);
      return;
    }
    if (sesiones.length === 0 && plantillas.length === 0 && comidasTotales.length === 0 && perfilTotal === null && alimentosGuardados.length === 0) {
      avisar("No hay sesiones, plantillas, comidas, perfil ni alimentos para respaldar.", true);
      return;
    }
    const contenido = JSON.stringify(
      construirRespaldo(sesiones, plantillas, usuarioEmail, comidasTotales, perfilTotal, alimentosGuardados),
      null,
      2
    );
    const archivo = new Blob([contenido], { type: "application/json" });
    const url = URL.createObjectURL(archivo);
    const enlace = document.createElement("a");
    enlace.href = url;
    enlace.download = `gymtrack-respaldo-${hoyISO()}.json`;
    enlace.click();
    URL.revokeObjectURL(url);
    avisar(
      `Respaldo descargado con ${resumir(sesiones.length, "sesión", "sesiones")}, ${resumir(plantillas.length, "plantilla", "plantillas")}, ${resumir(comidasTotales.length, "comida", "comidas")}${perfilTotal ? ", perfil" : ""}${alimentosGuardados.length > 0 ? ` y ${resumir(alimentosGuardados.length, "alimento", "alimentos")}` : ""}.`,
      false
    );
  }

  // Texto corto con conteo, p. ej. "3 sesiones" o "1 plantilla".
  function resumir(cantidad: number, singular: string, plural: string): string {
    return `${cantidad} ${cantidad === 1 ? singular : plural}`;
  }

  async function restaurar(evento: React.ChangeEvent<HTMLInputElement>): Promise<void> {
    const archivo = evento.target.files?.[0];
    // Limpiamos el input para poder elegir el mismo archivo otra vez.
    evento.target.value = "";
    if (!archivo) return;

    let datos: unknown;
    try {
      datos = JSON.parse(await archivo.text());
    } catch (error) {
      console.warn("El archivo no es un JSON válido:", error);
      avisar("El archivo no es un respaldo válido.", true);
      return;
    }

    const leido = leerRespaldo(datos);
    if (!leido) {
      avisar("El archivo no es un respaldo válido.", true);
      return;
    }

    const partes = [resumir(leido.sesiones.length, "sesión", "sesiones")];
    if (leido.conPlantillas) {
      partes.push(resumir(leido.plantillas.length, "plantilla", "plantillas"));
    }
    if (leido.conComidas) {
      partes.push(resumir(leido.comidas.length, "comida", "comidas"));
    }
    if (leido.conPerfil) {
      partes.push("perfil");
    }
    if (leido.conAlimentos) {
      partes.push(resumir(leido.alimentosCustom.length, "alimento", "alimentos"));
    }
    const descartes: string[] = [];
    if (leido.descartadasSesiones > 0) {
      descartes.push(`${leido.descartadasSesiones} sesiones descartadas por formato inválido`);
    }
    if (leido.descartadasPlantillas > 0) {
      descartes.push(`${leido.descartadasPlantillas} plantillas descartadas por formato inválido`);
    }
    if (leido.descartadasComidas > 0) {
      descartes.push(`${leido.descartadasComidas} comidas descartadas por formato inválido`);
    }
    if (leido.descartadosAlimentos > 0) {
      descartes.push(`${leido.descartadosAlimentos} alimentos descartados por formato inválido`);
    }
    const extra = descartes.length > 0 ? ` (${descartes.join(", ")})` : "";
    if (!window.confirm(`¿Reemplazar lo actual por ${partes.join(", ")} del respaldo?${extra}`)) return;
    // Lo que no se pudo guardar, para no anunciar un éxito falso.
    const fallos: string[] = [];
    onImportar(leido.sesiones);
    if (leido.conPlantillas) {
      await backendPlantillas.guardar(leido.plantillas).catch((error) => {
        console.warn("No se pudieron restaurar las plantillas:", error);
        fallos.push("plantillas");
      });
      onImportarPlantillas();
    }
    if (leido.conComidas) {
      await backendComidas.guardar(leido.comidas).catch((error) => {
        console.warn("No se pudieron restaurar las comidas:", error);
        fallos.push("comidas");
      });
      onImportarComidas(leido.comidas);
    }
    if (leido.conPerfil) {
      const perfilLeido = leido.perfil;
      if (perfilLeido) {
        await backendPerfil.guardar(perfilLeido).catch((error) => {
          console.warn("No se pudo restaurar el perfil:", error);
          fallos.push("perfil");
        });
      }
      onImportarPerfil(perfilLeido);
    }
    if (leido.conAlimentos) {
      await backendAlimentos.guardar(leido.alimentosCustom).catch((error) => {
        console.warn("No se pudieron restaurar los alimentos:", error);
        fallos.push("alimentos");
      });
      onImportarAlimentos();
    }
    if (fallos.length > 0) {
      avisar(
        `Restauración incompleta: no se pudo guardar ${fallos.join(", ")}. Comprueba tu conexión y restaura el archivo otra vez.`,
        true
      );
      return;
    }
    avisar(`Respaldo restaurado con ${partes.join(", ")}.${extra}`, false);
  }

  return (
    <section className="rounded-2xl border border-borde bg-tarjeta p-5 shadow-[0_8px_28px_rgba(0,0,0,0.35)]">
      <h2 className="mb-4 flex items-center gap-2 text-[1.15rem] font-semibold">
        Respaldo
      </h2>
      <p className="m-0 text-[0.8rem] text-suave">
        Guarda tus sesiones en un archivo para no perderlas si borras los datos del navegador.
      </p>

      <div className="my-3 flex flex-wrap gap-2">
        <button type="button" className={boton} onClick={descargar}>
          Descargar respaldo
        </button>
        <button
          type="button"
          className={boton}
          onClick={() => inputRef.current?.click()}
        >
          Restaurar respaldo
        </button>
        <input
          ref={inputRef}
          type="file"
          accept="application/json,.json"
          hidden
          onChange={restaurar}
          aria-label="Elegir archivo de respaldo"
        />
      </div>

      {mensaje && (
        <p
          className={
            esError
              ? "m-0 rounded-[10px] border border-error-borde bg-error-fondo p-[10px_12px] text-[0.9rem] text-error-texto"
              : "m-0 rounded-[10px] border border-exito-borde bg-exito-fondo p-[10px_12px] text-[0.9rem] text-exito-texto"
          }
        >
          {mensaje}
        </p>
      )}
    </section>
  );
}
