const boom = require('@hapi/boom');
const { Op, where } = require('sequelize');
const db = require('../../models');

class EmbarqueService {
  async create(data) {
    try {
      const embarque = await db.Embarque.create({ ...data, habilitado: true });
      return embarque;
    } catch (error) {
      throw boom.badRequest(error.message || 'Error al crear el embarque');
    }
  }


  async cargueMasivo(data) {
    let t;
    try {
      t = await db.sequelize.transaction();

      // Obtener todas las semanas vÃ¡lidas en la base de datos
      const semanasValidas = await db.semanas.findAll({ attributes: ["consecutivo", "id"] });

      // Crear un mapa con las semanas existentes
      const semanasSet = new Map(semanasValidas.map(s => [s.consecutivo, s.id]));

      // Arrays para datos vÃ¡lidos e invÃ¡lidos
      const datosValidos = [];
      const datosInvalidos = [];

      for (const item of data) {
        // Validar campos obligatorios
        const camposObligatorios = ['id_cliente', 'id_destino', 'id_naviera', 'id_buque', 'booking', 'bl'];
        const camposFaltantes = camposObligatorios.filter(campo => !item[campo]);

        if (camposFaltantes.length > 0) {
          throw boom.badRequest(`Faltan campos obligatorios: ${camposFaltantes.join(', ')}`);
        }

        // Validar formato de id_semana: debe ser como "S00-2000"
        const formatoSemana = /^S\d{2}-\d{4}$/;
        if (!formatoSemana.test(item.id_semana)) {
          throw boom.badRequest(`El campo id_semana tiene un formato invÃ¡lido: ${item.id_semana}. Debe ser como 'S00-2000'.`);
        }

        // Buscar o crear la semana si no existe
        if (!semanasSet.has(item.id_semana)) {
          // Extraer semana y aÃ±o del formato S00-2000
          const match = item.id_semana.match(/^S(\d{2})-(\d{4})$/);
          if (!match) {
            throw new Error(`Formato invÃ¡lido de id_semana: ${item.id_semana}`);
          }

          const [, semanaStr, anhoStr] = match;
          const semana = parseInt(semanaStr, 10);
          const anho = parseInt(anhoStr, 10);

          const [nuevaSemana] = await db.semanas.findOrCreate({
            where: {
              consecutivo: item.id_semana,
            },
            defaults: {
              consecutivo: item.id_semana,
              semana,
              anho
            },
            transaction: t
          });

          semanasSet.set(item.id_semana, nuevaSemana.id); // Guardar en el Set
        }


        // Asignar el ID correcto y campos adicionales
        datosValidos.push({
          ...item,
          id_semana: semanasSet.get(item.id_semana),
          viaje: item.viaje || "N/A",
          // SAE y anuncio ya no se cargan desde embarques: se escriben por linea en Gestion Documental.
          anuncio: null,
          sae: null,
        });
      }




      if (datosValidos.length === 0) {
        throw new Error("NingÃºn registro tiene una semana vÃ¡lida.");
      }

      // Insertar los datos transformados
      const embarques = await db.Embarque.bulkCreate(datosValidos, { transaction: t });

      await t.commit();

      return {
        mensaje: `Se insertaron ${embarques.length} registros.`,
        registrosInvalidos: datosInvalidos
      };
    } catch (error) {
      // t nunca se revertia si algo fallaba a mitad del loop (antes de llegar
      // al commit) — quedaba abierta colgada en MySQL, mismo patron ya
      // corregido en actualizarMasivo/otros servicios esta sesion.
      if (t && !t.finished) {
        await t.rollback();
      }
      if (error.isBoom) throw error;
      throw boom.badRequest(error.message || "Error al crear el embarque");
    }
  }

  async actualizarMasivo(data) {
    let t;
    try {
      t = await db.sequelize.transaction();

      // 1. Obtener y mapear semanas
      // AsegÃºrate de que Op estÃ© importado: const { Op } = require('sequelize');

      // 1. Filtrar valores nulos y eliminar duplicados de las semanas de entrada
      const getSemanaConsecutivo = (item) => {
        const value = item.id_semana || item.semana;
        return value ? String(value).trim().toUpperCase() : '';
      };

      const semanasABuscar = [...new Set(data.map(getSemanaConsecutivo).filter(Boolean))];

      // 2. Ejecutar la consulta con el array de semanas Ãºnicas
      const semanasValidas = await db.semanas.findAll({
        attributes: ["consecutivo", "id"],
        where: {
          // Usamos [Op.in] para claridad, aunque Sequelize lo infiere del array
          consecutivo: { [Op.in]: semanasABuscar }
        }
      });
      const semanasSet = new Map(semanasValidas.map(s => [s.consecutivo, s.id]));

      const updatesRealizados = [];
      const noEncontrados = [];

      for (const item of data) {
        // 2. ValidaciÃ³n: Asegurar que el identificador (bl) estÃ© presente.
        if (!item.bl) {
          // Se puede optar por lanzar un error o simplemente saltar el registro invÃ¡lido.
          // AquÃ­, lanzamos un error para detener la transacciÃ³n si falta un identificador.
          throw boom.badRequest('Falta el campo identificador "bl" en uno de los registros de actualizaciÃ³n.');
        }

        // bl/booking son VARCHAR, pero si la fila del Excel tiene una celda que
        // parece solo numeros (ej. "275896938" sin comillas), la libreria que
        // lo lee la entrega como number de JS, no string. Eso llega crudo al
        // WHERE de mas abajo (bl es indice unico), y MySQL en modo estricto
        // revienta con "Truncated incorrect DOUBLE value" al intentar comparar
        // ese numero contra otras filas de bl que si son alfanumericas
        // (BGA...) — mismo tipo de error que ya se vio con la columna sae.
        const blNormalizado = String(item.bl).trim();

        // 3. Preparar los cambios
        const changes = { ...item };
        if (changes.booking !== undefined && changes.booking !== null) {
          changes.booking = String(changes.booking).trim();
        }
        delete changes.bl; // El 'bl' se usa solo para el WHERE, no debe actualizarse si es la clave de bÃºsqueda.
        const semanaConsecutivo = getSemanaConsecutivo(changes);
        delete changes.semana;

        // Si se proporciona una nueva id_semana, realizar el proceso de findOrCreate
        if (semanaConsecutivo) {
          const formatoSemana = /^S\d{2}-\d{4}$/;
          if (!formatoSemana.test(semanaConsecutivo)) {
            throw boom.badRequest(`El campo semana tiene un formato invalido: ${semanaConsecutivo}. Debe ser como 'S00-2000'.`);
          }

          // Buscar o crear la semana si no existe (lÃ³gica reutilizada de cargueMasivo)
          if (!semanasSet.has(semanaConsecutivo)) {
            const match = semanaConsecutivo.match(/^S(\d{2})-(\d{4})$/);
            const [, semanaStr, anhoStr] = match;

            const [nuevaSemana] = await db.semanas.findOrCreate({
              where: { consecutivo: semanaConsecutivo },
              defaults: {
                consecutivo: semanaConsecutivo,
                semana: parseInt(semanaStr, 10),
                anho: parseInt(anhoStr, 10)
              },
              transaction: t
            });
            semanasSet.set(semanaConsecutivo, nuevaSemana.id);
          }

          // Asignar el ID de semana correcto al objeto de cambios
          changes.id_semana = semanasSet.get(semanaConsecutivo);
        }

        // 4. Ejecutar la actualizaciÃ³n (uso de update en lugar de bulkCreate)
        const [affectedRows] = await db.Embarque.update(changes, {
          where: { bl: blNormalizado },
          transaction: t
        });

        if (affectedRows > 0) {
          updatesRealizados.push(blNormalizado);
        } else {
          noEncontrados.push(blNormalizado);
        }
        // Si affectedRows es 0, significa que el registro con ese BL no se encontrÃ³.
      }

      const listaNoEncontrados = (lista) => {
        const muestra = lista.slice(0, 30).join(', ');
        return lista.length > 30 ? `${muestra} y ${lista.length - 30} mas` : muestra;
      };

      if (updatesRealizados.length === 0) {
        await t.rollback(); // Si no se actualizo nada, revertimos la transaccion
        throw boom.badRequest(`Ningun registro fue actualizado: no se encontro ningun embarque con estos BL: ${listaNoEncontrados(noEncontrados)}. Verifique que los BL existan (para crear embarques nuevos use "Cargue masivo").`);
      }

      await t.commit();

      const mensajeBase = `Se actualizaron ${updatesRealizados.length} registros exitosamente.`;
      return {
        message: noEncontrados.length
          ? `${mensajeBase} No se encontraron ${noEncontrados.length} BL: ${listaNoEncontrados(noEncontrados)}.`
          : mensajeBase,
        mensaje: mensajeBase,
        blsActualizados: updatesRealizados,
        blsNoEncontrados: noEncontrados
      };
    } catch (error) {
      // La transacciÃ³n NO se revierte sola: si algo falla a mitad del loop (antes de
      // llegar al commit/rollback de arriba), hay que revertirla explÃ­citamente o queda
      // abierta colgada en MySQL sosteniendo locks (mismo patrÃ³n de bug ya visto en
      // seguridad.service.js).
      if (t && !t.finished) {
        await t.rollback();
      }
      if (error.isBoom) throw error;
      throw boom.badRequest(error.message || "Error al realizar la actualizaciÃ³n masiva.");
    }
  }



  // Cargue/actualizacion masiva de embarques en un solo paso: si el BL ya existe se ACTUALIZA, si no
  // existe se CREA. Primero pregunta: sin `allowPartial`/`confirmar` solo devuelve el resumen
  // (que se actualizara, que se creara y que no se puede crear) y no toca la base.
  async cargarOActualizar(payload) {
    const filas = Array.isArray(payload) ? payload : (Array.isArray(payload?.rows) ? payload.rows : []);
    const confirmar = payload?.allowPartial === true || payload?.confirmar === true;
    if (filas.length === 0) throw boom.badRequest('El archivo no contiene registros.');

    const texto = (v) => (v === undefined || v === null ? '' : String(v).trim());
    const vacio = (v) => v === undefined || v === null || String(v).trim() === '';
    const fechaExcel = (v) => {
      // Las fechas de Excel llegan como numero de serie; se pasan a AAAA-MM-DD sin zona horaria.
      if (typeof v === 'number' && v > 0 && v < 2958466) {
        const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(v) * 86400000);
        return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
      }
      return v;
    };

    // Una fila por BL (si el BL se repite en el archivo, la ultima fila gana)
    const porBl = new Map();
    const sinBl = [];
    filas.forEach((fila, i) => {
      const bl = texto(fila.bl);
      if (!bl) { sinBl.push(i + 2); return; }
      porBl.set(bl, { ...(porBl.get(bl) || {}), ...fila, bl });
    });
    if (sinBl.length === filas.length) throw boom.badRequest('Ninguna fila tiene el campo "bl". El BL es el identificador del embarque.');

    const existentes = await db.Embarque.findAll({
      where: { bl: { [Op.in]: [...porBl.keys()] } }, attributes: ['id', 'bl'], raw: true
    });
    const idPorBl = new Map(existentes.map((e) => [e.bl, e.id]));

    const formatoSemana = /^S\d{2}-\d{4}$/;
    const obligatorios = ['id_cliente', 'id_destino', 'id_naviera', 'id_buque', 'booking'];
    const actualizar = [];
    const crear = [];
    const noSePuedenCrear = [];

    for (const [bl, fila] of porBl) {
      const semana = texto(fila.id_semana || fila.semana).toUpperCase();
      if (idPorBl.has(bl)) {
        actualizar.push({ bl, id: idPorBl.get(bl), fila, semana });
        continue;
      }
      const faltan = obligatorios.filter((c) => vacio(fila[c]));
      if (!semana) faltan.push('semana');
      if (faltan.length) {
        noSePuedenCrear.push({ bl, reason: `No existe y no se puede crear: faltan ${faltan.join(', ')}` });
      } else if (!formatoSemana.test(semana)) {
        noSePuedenCrear.push({ bl, reason: `No existe y la semana "${semana}" no tiene el formato S00-2000` });
      } else {
        crear.push({ bl, fila, semana });
      }
    }
    const lista = (arr, n = 30) => (arr.length > n ? `${arr.slice(0, n).join(', ')} y ${arr.length - n} mas` : arr.join(', '));

    if (actualizar.length === 0 && crear.length === 0) {
      throw boom.badRequest(`No hay nada que actualizar ni crear. ${noSePuedenCrear.map((x) => `${x.bl}: ${x.reason}`).slice(0, 10).join(' | ')}`);
    }

    if (!confirmar) {
      return {
        requiresUpsertConfirmation: true,
        message: `Se actualizaran ${actualizar.length} embarque(s) existente(s) y se crearan ${crear.length} nuevo(s)`
          + `${noSePuedenCrear.length ? `; ${noSePuedenCrear.length} no se pueden crear` : ''}. Confirma para continuar.`,
        actualizarCount: actualizar.length,
        crearCount: crear.length,
        blsActualizar: actualizar.slice(0, 50).map((x) => x.bl),
        blsCrear: crear.slice(0, 50).map((x) => x.bl),
        noSePuedenCrear
      };
    }

    const t = await db.sequelize.transaction();
    try {
      // Semanas: se crean las que no existan
      const consecutivos = [...new Set([...actualizar, ...crear].map((x) => x.semana).filter(Boolean))];
      const semanas = consecutivos.length
        ? await db.semanas.findAll({ attributes: ['consecutivo', 'id'], where: { consecutivo: { [Op.in]: consecutivos } }, transaction: t })
        : [];
      const idSemana = new Map(semanas.map((s) => [s.consecutivo, s.id]));
      for (const c of consecutivos) {
        if (idSemana.has(c)) continue;
        const m = c.match(/^S(\d{2})-(\d{4})$/);
        if (!m) throw boom.badRequest(`La semana "${c}" no tiene el formato S00-2000`);
        const [nueva] = await db.semanas.findOrCreate({
          where: { consecutivo: c },
          defaults: { consecutivo: c, semana: parseInt(m[1], 10), anho: parseInt(m[2], 10) },
          transaction: t
        });
        idSemana.set(c, nueva.id);
      }

      // Sin 'sae' ni 'anuncio': ahora se escriben por linea en Gestion Documental.
      const camposTexto = ['booking', 'viaje', 'observaciones'];
      const camposNumero = ['id_cliente', 'id_destino', 'id_naviera', 'id_buque'];
      const armar = (fila, semana) => {
        const cambios = {};
        camposTexto.forEach((c) => { if (!vacio(fila[c])) cambios[c] = texto(fila[c]); });
        camposNumero.forEach((c) => { if (!vacio(fila[c])) cambios[c] = Number(fila[c]); });
        ['fecha_zarpe', 'fecha_arribo'].forEach((c) => { if (!vacio(fila[c])) cambios[c] = fechaExcel(fila[c]); });
        if (!vacio(fila.habilitado)) cambios.habilitado = [true, 1, '1', 'true', 'TRUE', 'si', 'SI', 'Si'].includes(fila.habilitado);
        if (semana) cambios.id_semana = idSemana.get(semana);
        return cambios;
      };

      for (const x of actualizar) {
        const cambios = armar(x.fila, x.semana);
        if (Object.keys(cambios).length) await db.Embarque.update(cambios, { where: { id: x.id }, transaction: t });
      }
      if (crear.length) {
        await db.Embarque.bulkCreate(crear.map((x) => ({ ...armar(x.fila, x.semana), bl: x.bl, habilitado: true })), { transaction: t });
      }
      await t.commit();
    } catch (error) {
      if (!t.finished) await t.rollback();
      if (error.isBoom) throw error;
      throw boom.badRequest(error.message || 'Error al cargar los embarques.');
    }

    return {
      message: `Se actualizaron ${actualizar.length} y se crearon ${crear.length} embarque(s).`
        + `${noSePuedenCrear.length ? ` No se pudieron crear ${noSePuedenCrear.length} BL: ${lista(noSePuedenCrear.map((x) => x.bl))}.` : ''}`,
      actualizados: actualizar.length,
      creados: crear.length,
      blsActualizados: actualizar.map((x) => x.bl),
      blsCreados: crear.map((x) => x.bl),
      noCreados: noSePuedenCrear
    };
  }

  async find() {
    return db.Embarque.findAll({
      order: [['id', 'DESC']],
      include: [
        { model: db.Destino, required: false },
        { model: db.Naviera, required: false },
        { model: db.clientes, required: false },
        { model: db.Buque, required: false },
        { model: db.semanas, required: false }
      ]
    });
  }

  // Endpoint liviano para catálogos de selección (datalist, dropdowns)
  async getCatalogo() {
    return db.Embarque.findAll({
      attributes: ['id', 'bl', 'booking', 'id_cliente'],
      order: [['id', 'DESC']],
      include: [
        { model: db.semanas, attributes: ['consecutivo'], required: false },
        { model: db.clientes, attributes: ['id', 'cod'], required: false },
        { model: db.Naviera, attributes: ['cod', 'navieras'], required: false },
        { model: db.Buque, attributes: ['buque'], required: false },
        { model: db.Destino, attributes: ['cod', 'destino'], required: false },
      ],
    });
  }

  async findOne(id) {
    const embarque = await db.Embarque.findByPk(id, {
      include: [
        { model: db.Destino, required: false },
        { model: db.Naviera, required: false },
        { model: db.clientes, required: false },
        { model: db.Buque, required: false },
        { model: db.semanas, required: false }
      ]
    });
    if (!embarque) {
      throw boom.notFound('El embarque no existe');
    }
    return embarque;
  }

  async update(id, changes) {
    const embarque = await db.Embarque.findByPk(id);
    if (!embarque) {
      throw boom.notFound('El embarque no existe');
    }
    // SAE y anuncio se editan por linea en Gestion Documental (se sincronizan desde alla).
    const { sae, anuncio, sae_original, anuncio_original, ...resto } = changes || {}; // eslint-disable-line no-unused-vars
    changes = resto;
    await db.Embarque.update(changes, { where: { id } });
    return { message: 'El embarque fue actualizado', id, changes };
  }

  async delete(id) {
    const embarque = await db.Embarque.findByPk(id);
    if (!embarque) {
      throw boom.notFound('El embarque no existe');
    }
    await db.Embarque.destroy({ where: { id } });
    return { message: 'El embarque fue eliminado', id };
  }


  async paginate(offset, limit, filters = {}) {
    const parsedOffset = (parseInt(offset) - 1) * parseInt(limit);
    const whereClause = { ...filters };
    const { semana, cliente, booking, naviera, destino, bl, anuncio, viaje, buque, sae } = whereClause;
    const buildIncludeFilter = (field, value) => {
      const normalizedValue = String(value || '').trim();
      if (!normalizedValue) {
        return undefined;
      }

      return { [field]: { [Op.like]: `%${normalizedValue}%` } };
    };

    const buildInclude = (model, field, value) => {
      const includeWhere = buildIncludeFilter(field, value);
      return {
        model,
        required: Boolean(includeWhere),
        ...(includeWhere ? { where: includeWhere } : {}),
      };
    };

    const { rows: result, count: total } = await db.Embarque.findAndCountAll({
      // Solo se filtra por los campos escritos: un LIKE '%%' sobre un campo NULL (p. ej. embarques
      // cargados sin SAE ni anuncio) los dejaba por fuera de la tabla.
      where: {
        ...Object.fromEntries(
          Object.entries({ booking, viaje, bl })
            .map(([k, v]) => [k, String(v || '').trim()])
            .filter(([, v]) => v)
            .map(([k, v]) => [k, { [Op.like]: `%${v}%` }])
        ),
        // SAE y anuncio: se buscan en el valor del embarque (sincronizado desde Gestion Documental,
        // o el viejo si la linea no tiene) y en el viejo guardado.
        ...(String(sae || '').trim() ? { [Op.and]: [{ [Op.or]: [{ sae: { [Op.like]: `%${String(sae).trim()}%` } }, { sae_original: { [Op.like]: `%${String(sae).trim()}%` } }] }] } : {}),
        ...(String(anuncio || '').trim() ? { [Op.or]: [{ anuncio: { [Op.like]: `%${String(anuncio).trim()}%` } }, { anuncio_original: { [Op.like]: `%${String(anuncio).trim()}%` } }] } : {}),
      },
      limit: parseInt(limit),
      offset: parsedOffset,
      order: [['id', 'DESC']],
      include: [
        buildInclude(db.Destino, 'destino', destino),
        buildInclude(db.Naviera, 'navieras', naviera),
        buildInclude(db.clientes, 'cod', cliente),
        buildInclude(db.Buque, 'buque', buque),
        buildInclude(db.semanas, 'consecutivo', semana)
      ],
      distinct: true // Asegura que el conteo sea correcto y no se dupliquen los registros.
    });
    // SAE de Gestion Documental: las de las lineas (Finca/Puerto) de cada embarque.
    const ids = result.map((e) => e.id);
    const saesGd = {};
    const anunciosGd = {};
    if (ids.length) {
      const lineas = await db.sequelize.query(
        "SELECT fila_clave, sae, anuncio FROM gd_lineas WHERE SUBSTRING_INDEX(fila_clave, '|', 1) IN (:ids)",
        { replacements: { ids: ids.map(String) }, type: db.Sequelize.QueryTypes.SELECT }
      );
      lineas.forEach((l) => {
        const [id, lugar] = l.fila_clave.split('|');
        String(l.sae || '').split(',').map((s) => s.trim()).filter(Boolean)
          .forEach((s) => (saesGd[id] = saesGd[id] || []).push({ sae: s, lugar }));
        String(l.anuncio || '').split(',').map((s) => s.trim()).filter(Boolean)
          .forEach((s) => (anunciosGd[id] = anunciosGd[id] || []).push({ anuncio: s, lugar }));
      });
    }
    const data = result.map((e) => ({ ...e.toJSON(), saes_gd: saesGd[e.id] || [], anuncios_gd: anunciosGd[e.id] || [] }));
    return { data, total };
  }

  async exportExcel(offset, limit, body = {}) {
    const sequelize = db.sequelize;
    const pLimit = Number(limit) || 500;
    const pOffset = Number(offset) ? (Number(offset) - 1) * pLimit : 0;

    const where = ['1=1'];
    const params = [];

    if (body.semana) {
      where.push('s.consecutivo LIKE ?');
      params.push(`%${body.semana}%`);
    }
    if (body.cliente) {
      where.push('c.cod LIKE ?');
      params.push(`%${body.cliente}%`);
    }
    if (body.booking) {
      where.push('e.booking LIKE ?');
      params.push(`%${body.booking}%`);
    }
    if (body.bl) {
      where.push('e.bl LIKE ?');
      params.push(`%${body.bl}%`);
    }
    if (body.naviera) {
      where.push('n.navieras LIKE ?');
      params.push(`%${body.naviera}%`);
    }
    if (body.destino) {
      where.push('d.cod LIKE ?');
      params.push(`%${body.destino}%`);
    }
    if (body.anuncio) {
      where.push('e.anuncio LIKE ?');
      params.push(`%${body.anuncio}%`);
    }
    if (body.viaje) {
      where.push('e.viaje LIKE ?');
      params.push(`%${body.viaje}%`);
    }
    if (body.buque) {
      where.push('b.buque LIKE ?');
      params.push(`%${body.buque}%`);
    }
    if (body.sae) {
      where.push('e.sae LIKE ?');
      params.push(`%${body.sae}%`);
    }
    if (body.habilitado !== undefined) {
      where.push('e.habilitado = ?');
      params.push(body.habilitado ? 1 : 0);
    }

    const sql = `
      SELECT
        e.id, e.booking, e.bl, e.viaje, e.anuncio, e.sae,
        e.fecha_zarpe, e.fecha_arribo,
        s.consecutivo AS sem,
        c.cod AS cliente,
        n.navieras AS naviera,
        d.cod AS destino,
        b.buque
      FROM Embarques e
      LEFT JOIN semanas s ON e.id_semana = s.id
      LEFT JOIN clientes c ON e.id_cliente = c.id
      LEFT JOIN Navieras n ON e.id_naviera = n.id
      LEFT JOIN Destinos d ON e.id_destino = d.id
      LEFT JOIN Buques b ON e.id_buque = b.id
      WHERE ${where.join(' AND ')}
      ORDER BY e.id DESC
      LIMIT ? OFFSET ?
    `;

    const [rows, countRows] = await Promise.all([
      sequelize.query(sql + ';', { replacements: [...params, pLimit, pOffset], type: sequelize.QueryTypes.SELECT }),
      sequelize.query(
        `SELECT COUNT(*) AS total FROM Embarques e
         LEFT JOIN semanas s ON e.id_semana = s.id
         LEFT JOIN clientes c ON e.id_cliente = c.id
         LEFT JOIN Navieras n ON e.id_naviera = n.id
         LEFT JOIN Destinos d ON e.id_destino = d.id
         LEFT JOIN Buques b ON e.id_buque = b.id
         WHERE ${where.join(' AND ')}`,
        { replacements: params, type: sequelize.QueryTypes.SELECT }
      )
    ]);

    return { data: rows, total: countRows[0]?.total || 0 };
  }
}

module.exports = EmbarqueService;

