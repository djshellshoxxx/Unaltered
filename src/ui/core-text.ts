// Presentation of fixed English messages produced by src/core (errors, verdict details, cleaning reports).
// Core stays language-neutral for the CLI and exported JSON; views translate at render time, so a language switch
// re-renders retained English text correctly. Unknown text is returned unchanged, never hidden.
import { crc32 } from '../core/crc32';
import { getLang } from './strings';

// Exact messages are keyed by the CRC-32 (base 36) of the English text, which the comment repeats: shipping the English
// a second time would double the catalogue's share of the bundle. The unit test names the key for a new message.
export const CORE_ES: Readonly<Record<string, string>> = {
  '89dbkg': 'Algo salió mal.', // Something went wrong.
  'izm2yi': 'Cancelado.', // Cancelled.
  'sg60zj': 'Aún sin confirmar.', // Not yet confirmed.
  // Receipts
  'wqi4e4': 'El recibo es válido, pero se creó para otro archivo. Este archivo no es el que se selló.', // The receipt is valid but was made for a different file. This file differs from the one that was stamped.
  '10rp6b3': 'El recibo no compromete ningún dato.', // The receipt does not commit to anything.
  'i5gr3y': 'El archivo coincide con el recibo, pero aún no está anclado en Bitcoin. Pendiente todavía no es prueba.', // The file matches the receipt, but it is not anchored in Bitcoin yet. Pending is not proof yet.
  '1xhd1zd': 'El recibo contiene una cantidad inverosímil de atestaciones de Bitcoin.', // The receipt contains an implausible number of Bitcoin attestations.
  '14cazme': 'Los exploradores de bloques dieron respuestas distintas. No confíes en este resultado; verifica con tu propio nodo de Bitcoin.', // The block explorers gave different answers. Do not trust this result; verify with your own Bitcoin node.
  '1msw304': 'El recibo no conduce al bloque de Bitcoin que afirma.', // The receipt does not lead to the Bitcoin block it claims.
  '1hzzj0j': 'El archivo coincide con el recibo y el recibo está anclado en la cadena de bloques de Bitcoin.', // The file matches the receipt and the receipt is anchored in the Bitcoin blockchain.
  '1gh427m': 'No se pudo leer el recibo.', // The receipt could not be read.
  '12c3c9x': 'El recibo contiene un valor demasiado grande.', // The receipt contains an oversized value.
  '1s20sih': 'El recibo contiene una operación desconocida.', // The receipt contains an unknown operation.
  'lj2s9j': 'Este recibo usa una operación que esta versión no admite.', // This receipt uses an operation this version does not support.
  '1g48nd5': 'El recibo contiene una altura de bloque de Bitcoin no válida.', // The receipt contains an invalid Bitcoin block height.
  'xkc93h': 'El recibo indica una dirección de calendario no válida.', // The receipt names an invalid calendar address.
  '1j17r43': 'El recibo contiene un tipo de atestación desconocido.', // The receipt contains an unknown attestation type.
  '1weu94b': 'El recibo contiene demasiadas atestaciones.', // The receipt contains too many attestations.
  '13ad7m1': 'El recibo es demasiado complejo.', // The receipt is too complex.
  '1l4whad': 'El recibo tiene demasiados niveles anidados.', // The receipt is nested too deeply.
  '19d6n9f': 'Los datos son demasiado grandes.', // The data is too large.
  '1i3h9l': 'El archivo de recibo es demasiado grande.', // The receipt file is too large.
  '10l7jy3': 'Esta versión de recibo no es compatible.', // This receipt version is not supported.
  '1r1gv7f': 'Este recibo usa un tipo de huella distinto de SHA-256, que no es compatible.', // This receipt uses a fingerprint type other than SHA-256, which is not supported.
  'faysm5': 'El compromiso raíz del recibo no coincide con su huella de archivo.', // The receipt root commitment differs from its file fingerprint.
  '1jzzu07': 'El recibo termina de forma inesperada.', // The receipt ends unexpectedly.
  'yoknxt': 'Un número del recibo es demasiado grande.', // A number in the receipt is too large.
  '12woooz': 'Un campo del recibo tiene una longitud no válida.', // A field in the receipt has an invalid length.
  'oqq29f': 'Datos sobrantes en una atestación.', // Trailing data in an attestation.
  '1blc4nv': 'El recibo repite una operación en el mismo sello de tiempo.', // The receipt repeats an operation at the same timestamp.
  '1m0lnqi': 'Operación no válida en el recibo.', // Invalid operation in the receipt.
  'eytm5t': 'Datos inesperados después del final del recibo.', // Unexpected data after the end of the receipt.
  '1n5mndi': 'Esto no es un recibo de OpenTimestamps.', // This is not an OpenTimestamps receipt.
  '1sph6a3': 'El recibo tiene un tipo de huella desconocido.', // The receipt has an unknown fingerprint type.
  'axs9tq': 'El recibo contiene un argumento de operación no válido.', // The receipt contains an invalid operation argument.
  // Trusted header
  'qfaiin': 'La evidencia de cabecera de confianza no es válida.', // Invalid trusted header evidence.
  'hermxy': 'La cabecera aportada no coincide con el hash de bloque esperado.', // The supplied header does not match its expected block hash.
  '16s4tin': 'Esto no es un informe de verificación de Unaltered válido.', // This is not a valid Unaltered verification report.
  'kt2gzg': 'Este informe no recoge un resultado confirmado en Bitcoin.', // This report does not record a confirmed Bitcoin result.
  '90axql': 'Este informe no incluye la cabecera del bloque. Verifica el recibo en línea otra vez para guardar un informe nuevo.', // This report does not include the block header. Verify the receipt online again to save a new report.
  's9rnlu': 'El archivo no coincide con el recibo.', // The file differs from the receipt.
  '101b97c': 'El recibo no tiene atestación de Bitcoin. Pendiente todavía no es prueba.', // The receipt has no Bitcoin attestation. Pending is not proof yet.
  '590434': 'Demasiadas atestaciones de Bitcoin distintas.', // Too many distinct Bitcoin attestations.
  '1bliln4': 'Ninguna atestación de Bitcoin indica la altura de la cabecera aportada.', // No Bitcoin attestation names the supplied header height.
  '1ycaz31': 'El recibo no conduce a la raíz de Merkle de la cabecera aportada.', // The receipt does not lead to the supplied header Merkle root.
  'o90blw': 'El archivo y el recibo coinciden con la cabecera aportada. Su pertenencia a la cadena y su altura se dan por ciertas; no se comprueba el consenso de Bitcoin.', // The file and receipt match the supplied header. Chain membership and height remain trusted inputs; Bitcoin consensus is not checked.
  // Calendars, explorers and network
  '1w51m5j': 'No hay nada que sellar.', // Nothing to stamp.
  '1rexabc': 'Una huella tiene una longitud incorrecta.', // A fingerprint has the wrong length.
  '1eqqjhk': 'No hay servidores de calendario seleccionados.', // No calendar servers are selected.
  'fu01mr': 'El servidor envió una respuesta vacía.', // The server sent an empty answer.
  '1v22vlm': 'Una cabecera de bloque tenía un tamaño incorrecto.', // A block header had the wrong size.
  'lly8us': 'Altura de bloque no válida.', // Invalid block height.
  '9aozv': 'Un explorador de bloques envió un hash de bloque no válido.', // A block explorer sent an invalid block hash.
  'l23r8p': 'Un explorador de bloques envió una cabecera de bloque no válida.', // A block explorer sent an invalid block header.
  '13lblso': 'Un explorador de bloques envió una cabecera que no coincide con su hash.', // A block explorer sent a header that does not match its block hash.
  'qv6y3s': 'Se bloqueó una dirección no válida.', // Blocked an invalid address.
  'd01vp6': 'Se bloqueó una conexión que no es HTTPS normal.', // Blocked a connection that is not plain HTTPS.
  '1ge6pne': 'Se bloqueó una conexión a un servidor que no está en la lista permitida.', // Blocked a connection to a server that is not on the allowed list.
  '1qe6w7a': 'La respuesta de un servidor superó el tamaño permitido.', // A server reply was larger than allowed.
  '7snqng': 'Un servidor tardó demasiado en responder.', // A server took too long to answer.
  '74ic3s': 'No se pudo contactar con un servidor.', // Could not reach a server.
  // Files and hashing
  'epvjt': 'El navegador dejó de entregar el archivo. Inténtalo de nuevo o cópialo antes a un disco local.', // The browser stopped delivering the file. Try again, or copy the file to a local disk first.
  '1kwd18r': 'El archivo terminó antes del tamaño declarado.', // The file ended before its declared size.
  '14n90ef': 'Un fragmento del archivo superó su tamaño declarado.', // A file slice exceeded its declared size.
  'xg8qi': 'Error interno: dos cálculos de la huella no coinciden. No uses este resultado.', // Internal error: two fingerprint calculations disagree. Do not use this result.
  '44v03k': 'No se pudo leer la imagen QR. Prueba con un PNG o JPEG nítido, con cada QR completo y su borde blanco visible.', // The QR image could not be read. Try a clear PNG or JPEG, with each complete QR and its white border visible.
  // Cleaning: why a file could not be cleaned
  'jpbzlf': 'Este tipo de archivo puede contener datos ocultos que no podemos quitar.', // This file type may contain hidden data we cannot remove.
  'o06jwg': 'Este archivo es demasiado grande para limpiarlo con seguridad en el navegador.', // This file is too large to clean safely in the browser.
  'lmdqhl': 'El MP3 limpio no empieza con una trama de audio.', // Cleaned MP3 does not start with an audio frame.
  'atvyos': 'El MP3 limpio aún termina con bytes que parecen una etiqueta.', // Cleaned MP3 still ends with tag-like bytes.
  '7kl4l4': 'El WAV limpio no superó la validación.', // Cleaned WAV failed validation.
  '1i7q2fg': 'El WAV limpio no es estable.', // Cleaned WAV is not stable.
  'k2ulob': 'No es un archivo JPEG.', // Not a JPEG file.
  '1shzeya': 'Datos inesperados entre segmentos JPEG.', // Unexpected data between JPEG segments.
  'mzmaf7': 'El JPEG termina de forma inesperada.', // The JPEG ends unexpectedly.
  '1mhxlzj': 'Marcador JPEG no válido.', // Invalid JPEG marker.
  'km39wa': 'Marcador de inicio de imagen inesperado.', // Unexpected start-of-image marker.
  '1sjvzh': 'Marcador inesperado en la cabecera JPEG.', // Unexpected marker in JPEG header.
  '17n0qpt': 'Un segmento JPEG tiene una longitud no válida.', // A JPEG segment has an invalid length.
  '181siyd': 'Este tipo de JPEG (codificación aritmética o jerárquica) no se puede limpiar con seguridad.', // This kind of JPEG (arithmetic or hierarchical coding) cannot be cleaned safely.
  '1uptk1y': 'Una tabla de cuantización JPEG está mal formada.', // A JPEG quantisation table is malformed.
  '5bgxp4': 'Un segmento de tabla JPEG está mal formado.', // A JPEG table segment is malformed.
  '1n0do60': 'El JPEG tiene varias cabeceras de imagen.', // Multiple frame headers in a JPEG.
  'rbg05n': 'Una cabecera de imagen JPEG está mal formada.', // A JPEG frame header is malformed.
  'zugqav': 'Este JPEG define su altura más tarde (DNL) y no se puede limpiar con seguridad.', // This JPEG defines its height later (DNL) and cannot be cleaned safely.
  '1jguz69': 'Apareció un barrido JPEG antes de su cabecera de imagen.', // A JPEG scan appeared before its frame header.
  'v4r3i9': 'Una cabecera de barrido JPEG está mal formada.', // A JPEG scan header is malformed.
  'uarzuc': 'El JPEG está truncado (sin marcador final).', // The JPEG is truncated (no end marker).
  '173vzw9': 'El JPEG no contiene datos de imagen.', // The JPEG contains no image data.
  '12t8gbb': 'No es un archivo PNG.', // Not a PNG file.
  'bbloup': 'El PNG termina de forma inesperada.', // The PNG ends unexpectedly.
  '1totgmh': 'Un bloque PNG tiene una longitud no válida.', // A PNG chunk has an invalid length.
  '1ftxoa7': 'Un bloque PNG tiene un nombre no válido.', // A PNG chunk has an invalid name.
  '1jkf7hp': 'Un bloque PNG no superó la comprobación de integridad.', // A PNG chunk failed its integrity check.
  'yddhfr': 'El PNG no empieza con un bloque de cabecera.', // The PNG does not start with a header chunk.
  '1sdl56': 'Los PNG animados no se pueden limpiar con seguridad.', // Animated PNG files cannot be cleaned safely.
  '190w4ks': 'Bloque de cabecera PNG no válido.', // Invalid PNG header chunk.
  '16dk6tf': 'Orden de bloques PNG no válido.', // Invalid PNG chunk order.
  '1ez0c4q': 'Bloque sRGB no válido.', // Invalid sRGB chunk.
  '6qlzzd': 'Paleta PNG no válida.', // Invalid PNG palette.
  '1cyqvfk': 'Bloque de transparencia PNG no válido.', // Invalid PNG transparency chunk.
  'a1s246': 'Este PNG usa datos de transparencia que los navegadores interpretan de forma distinta, así que no se puede limpiar con seguridad.', // This PNG uses transparency data that browsers interpret differently, so it cannot be cleaned safely.
  '1ulk3z4': 'Los datos de un PNG indexado necesitan una paleta.', // Indexed PNG image data requires a palette.
  '1edn0j1': 'Los datos de imagen del PNG no son contiguos.', // PNG image data is not contiguous.
  '1ymrg3y': 'Bloque final PNG no válido.', // Invalid PNG end chunk.
  'x9suk9': 'El PNG contiene un bloque obligatorio desconocido.', // The PNG contains an unknown required chunk.
  '3zpkww': 'El PNG está truncado (sin bloque final).', // The PNG is truncated (no end chunk).
  '55br2b': 'El PNG no contiene datos de imagen.', // The PNG contains no image data.
  'otkq4h': 'Los archivos de audio RF64 no se pueden limpiar con seguridad.', // RF64 audio files cannot be cleaned safely.
  '1wjkz2g': 'No es un archivo WAV.', // Not a WAV file.
  '9t6c5z': 'El contenedor WAV tiene una longitud no válida.', // The WAV container has an invalid length.
  'jr0oqx': 'Un bloque WAV tiene una longitud no válida.', // A WAV chunk has an invalid length.
  'zurxbs': 'La cabecera WAV no indica la longitud del audio. Puede que la grabación esté incompleta.', // The WAV header gives no length for the audio. The recording may be unfinished.
  '1ofpd5z': 'La cabecera WAV está mal formada.', // The WAV header is malformed.
  '1fddrmy': 'Los archivos de audio XMA no se pueden limpiar con seguridad.', // XMA audio files cannot be cleaned safely.
  '1qbcwjp': 'El WAV termina con una cabecera de bloque incompleta.', // The WAV file ends with a partial chunk header.
  'y5vo1j': 'Al WAV le falta el formato o los datos de audio.', // The WAV file is missing its format or audio data.
  'na0ytc': 'El MP3 no contiene tramas de audio.', // The MP3 contains no audio frames.
  'pwt9vi': 'El MP3 contiene audio mal formado o datos finales no reconocidos.', // The MP3 contains malformed audio or unrecognised trailing data.
  '1phtkil': 'Una trama MP3 usa una tasa de bits o de muestreo reservada.', // An MP3 frame has a reserved bitrate or sample rate.
  '1nwqy64': 'Los MP3 de formato libre no se pueden limpiar con seguridad.', // Free-format MP3 cannot be cleaned safely.
  'tzd7j': 'Una trama de audio MP3 está truncada.', // An MP3 audio frame is truncated.
  '1oyqbk': 'La versión de la etiqueta ID3 no es compatible.', // The ID3 tag version is unsupported.
  '1xamcb8': 'La etiqueta ID3 está mal formada.', // The ID3 tag is malformed.
  'grkz80': 'El pie ID3 está mal formado.', // The ID3 footer is malformed.
  'vbfgs8': 'El pie ID3 no coincide con su cabecera.', // The ID3 footer does not match its header.
  '1elutvu': 'No se encontró audio MP3 donde se esperaba.', // No MP3 audio was found where expected.
  '160vrwb': 'La etiqueta APE está mal formada.', // The APE tag is malformed.
  'g25t1r': 'El final del MP3 podría ser audio o una etiqueta de metadatos, así que no se puede limpiar con seguridad.', // The end of the MP3 could be audio or a metadata tag, so it cannot be cleaned safely.
  // Cleaning: what was removed
  'a5gygs': 'Miniatura JFIF incrustada', // Embedded JFIF thumbnail
  'jwbi6b': 'Datos adicionales en la cabecera JFIF', // Extra JFIF header data
  '1bbh5g3': 'Cabecera JFIF adicional', // Extra JFIF header
  '5rwhb1': 'incluida la ubicación GPS', // including GPS location
  '593npm': 'incluida la marca o el modelo de la cámara', // including camera make or model
  'cs3dhc': 'incluido el número de serie', // including serial number
  'tp7f53': 'incluidas la fecha y la hora', // including date and time
  'ful9s4': 'incluido el nombre del programa', // including software name
  '1qusyos': 'incluida una miniatura incrustada', // including embedded thumbnail
  '3i4cbo': 'Datos de cámara (EXIF)', // Camera data (EXIF)
  '1dsh9jd': 'Datos de edición (XMP)', // Editing data (XMP)
  '3n7840': 'Perfil de color (ICC)', // Colour profile (ICC)
  'h09lnf': 'Datos de varias imágenes (MPF)', // Multi-picture data (MPF)
  'gny5ze': 'Datos de Photoshop / IPTC (APP13)', // Photoshop / IPTC data (APP13)
  'pgtzao': 'Comentario', // Comment
  '2pm1d': 'Otros datos no reconocidos', // Other unrecognised data
  'dq3xj3': 'Bits de transparencia sin uso (tRNS)', // Unused transparency sample bits (tRNS)
  'zgujgu': 'Datos de texto (pueden incluir XMP)', // Text data (may include XMP)
  '15gqogg': 'Fecha de modificación', // Modification time
  'ghwm83': 'Información del espacio de color', // Colour space information
  '1i5hwzz': 'Bloques de metadatos adicionales', // Additional metadata chunks
  '1t61nna': 'etiquetas de texto (LIST)', // text tags (LIST)
  '1abkr2h': 'información de radiodifusión (bext)', // broadcast info (bext)
  '13e3mxq': 'metadatos iXML', // iXML metadata
  'r9x9p3': 'etiqueta ID3', // ID3 tag
  'ljw6w3': 'metadatos XMP', // XMP metadata
  '1ekt40a': 'ID de muestreador y datos privados (smpl)', // sampler ID and private data (smpl)
  '156ubq8': 'relleno de bloque distinto de cero', // non-zero chunk padding
  'j5jaka': 'datos tras el final del archivo', // data after the end of the file
  '5vu4lb': 'Etiquetas ID3v2 (título, artista, comentarios, portada)', // ID3v2 tags (title, artist, comments, cover art)
  '1gma7vz': 'Etiqueta ID3v1', // ID3v1 tag
  'f57z3b': 'Etiqueta APEv2', // APEv2 tag
};

// Messages with variable parts: # stands for a number and * for any text; the Spanish repeats them in the same order.
export const CORE_ES_PATTERNS: readonly (readonly [string, string])[] = [
  ['Could not reach enough independent block explorers (# answered, at least # needed). Try again, or verify with your own Bitcoin node.', 'No se pudo contactar con suficientes exploradores de bloques independientes (respondieron #, se necesitan al menos #). Inténtalo de nuevo o verifica con tu propio nodo de Bitcoin.'],
  ['This receipt contains a * attestation, which this version does not support.', 'Este recibo contiene una atestación de *, que esta versión no admite.'],
  ['Stamp at most # files in one batch.', 'Sella como máximo # archivos por lote.'],
  ['The server answered with status #.', 'El servidor respondió con el estado #.'],
  ['Only # of the # required calendar servers accepted the fingerprint.', 'Solo # de los # servidores de calendario necesarios aceptaron la huella.'],
  ['A block explorer answered with status #.', 'Un explorador de bloques respondió con el estado #.'],
  // The captured text is a diagnostic code (or a translated audio self-check), so it is labelled as one.
  ['Internal self-check failed: *', 'Falló la comprobación interna (código de diagnóstico: *)'],
  ['Hidden data after the end of the image (# bytes)', 'Datos ocultos tras el final de la imagen (# bytes)'],
  ['Other application data (APP#)', 'Otros datos de aplicación (APP#)'],
  ['Other data (*)', 'Otros datos (*)'],
  ['duplicate chunk (*)', 'bloque duplicado (*)'],
  ['malformed chunk (*)', 'bloque mal formado (*)'],
  ['extra data (*)', 'datos adicionales (*)'],
  ['unknown chunk (*)', 'bloque desconocido (*)'],
];

const HOLE = /[#*]/g;
const patterns = CORE_ES_PATTERNS.map(([en, es]) => ({
  en,
  es,
  re: new RegExp(`^${en.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(HOLE, (h) => (h === '#' ? '(\\d+)' : '(.*)'))}$`),
}));

export const coreKey = (message: string): string => crc32(new TextEncoder().encode(message)).toString(36);

/** Entries matching a message: the exact one (by key), otherwise every anchored pattern (the tests require one). */
export function matchingEntries(message: string): string[] {
  const key = coreKey(message);
  if (Object.prototype.hasOwnProperty.call(CORE_ES, key)) return [key];
  return patterns.filter((p) => p.re.test(message)).map((p) => p.en);
}

export function coreText(message: string): string {
  if (getLang() !== 'es') return message;
  const exact = CORE_ES[coreKey(message)];
  if (exact !== undefined) return exact;
  for (const { es, re } of patterns) {
    const values = re.exec(message)?.slice(1);
    let at = 0;
    // A captured value can itself be a core message (the self-check reason); anything else comes back unchanged.
    if (values) return es.replace(HOLE, () => coreText(values[at++]!));
  }
  return message;
}
