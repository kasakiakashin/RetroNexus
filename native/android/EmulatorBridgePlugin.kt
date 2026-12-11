package com.retronexus.launcher.plugins

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ComponentName
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.drawable.Drawable
import android.net.Uri
import android.os.Build
import android.provider.DocumentsContract
import android.provider.Settings
import android.util.Base64
import androidx.activity.result.ActivityResult
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.documentfile.provider.DocumentFile
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.ByteArrayOutputStream
import java.util.concurrent.Executors

@CapacitorPlugin(name = "EmulatorBridge")
class EmulatorBridgePlugin : Plugin() {

    companion object {
        private const val MAX_SCAN_DEPTH = 4
        private const val MAX_COVER_DIMENSION = 600
    }

    private val ioExecutor = Executors.newSingleThreadExecutor()

    // Tela cheia estilo console: barras do Android escondidas, aparecem com um deslize
    @Volatile
    private var immersive = false

    private fun applyImmersive() {
        val act = activity ?: return
        act.runOnUiThread {
            val controller = WindowCompat.getInsetsController(act.window, act.window.decorView)
            if (immersive) {
                controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                controller.hide(WindowInsetsCompat.Type.systemBars())
            } else {
                controller.show(WindowInsetsCompat.Type.systemBars())
            }
        }
    }

    @PluginMethod
    fun setImmersive(call: PluginCall) {
        immersive = call.getBoolean("enabled", true) ?: true
        applyImmersive()
        call.resolve()
    }

    // Ao voltar de um emulador o Android pode mostrar as barras de novo
    override fun handleOnResume() {
        super.handleOnResume()
        if (immersive) applyImmersive()
    }

    /**
     * 1. Verifica quais emuladores (packages) estão instalados via PackageManager.
     * Requer <queries> no AndroidManifest.xml para Android 11+ (API 30+).
     */
    @PluginMethod
    fun checkInstalledPackages(call: PluginCall) {
        val packages = call.getArray("packages") ?: JSArray()
        val pm = context.packageManager
        val results = JSObject()

        for (i in 0 until packages.length()) {
            val pkg = packages.optString(i, "").trim()
            if (pkg.isEmpty()) continue

            val entry = JSObject()
            try {
                val info = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    pm.getPackageInfo(pkg, PackageManager.PackageInfoFlags.of(0))
                } else {
                    @Suppress("DEPRECATION")
                    pm.getPackageInfo(pkg, 0)
                }
                entry.put("installed", true)
                entry.put("versionName", info.versionName ?: "")
            } catch (_: PackageManager.NameNotFoundException) {
                entry.put("installed", false)
                entry.put("versionName", "")
            }
            results.put(pkg, entry)
        }

        val response = JSObject()
        response.put("results", results)
        call.resolve(response)
    }

    /**
     * 2. Abre o seletor nativo de pastas via Storage Access Framework (SAF).
     */
    @PluginMethod
    fun pickRomDirectory(call: PluginCall) {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).apply {
            addFlags(
                Intent.FLAG_GRANT_READ_URI_PERMISSION or
                    Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION or
                    Intent.FLAG_GRANT_PREFIX_URI_PERMISSION
            )
        }
        startActivityForResult(call, intent, "handlePickDirectoryResult")
    }

    @ActivityCallback
    private fun handlePickDirectoryResult(call: PluginCall, result: ActivityResult) {
        if (result.resultCode != Activity.RESULT_OK || result.data?.data == null) {
            call.resolve(JSObject().put("cancelled", true))
            return
        }

        val treeUri: Uri = result.data!!.data!!
        val takeFlags = result.data!!.flags and
            (Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION)

        try {
            context.contentResolver.takePersistableUriPermission(
                treeUri,
                if (takeFlags != 0) takeFlags else Intent.FLAG_GRANT_READ_URI_PERMISSION
            )
        } catch (_: SecurityException) {
            // Alguns provedores SAF não emitem permissão persistente; prossegue com a permissão da sessão.
        }

        val docTree = DocumentFile.fromTreeUri(context, treeUri)
        val displayName = docTree?.name ?: resolvePhysicalPath(treeUri)

        val response = JSObject().apply {
            put("cancelled", false)
            put("treeUri", treeUri.toString())
            put("displayName", displayName)
        }
        call.resolve(response)
    }

    /**
     * 3. Escaneia recursivamente uma pasta SAF filtrando pelas extensões de ROM cadastradas.
     */
    @PluginMethod
    fun scanRomDirectory(call: PluginCall) {
        val treeUriStr = call.getString("treeUri")
        if (treeUriStr.isNullOrBlank()) {
            call.reject("Parâmetro treeUri é obrigatório.")
            return
        }

        val extArray = call.getArray("extensions") ?: JSArray()
        val allowedExts = mutableSetOf<String>()
        for (i in 0 until extArray.length()) {
            val raw = extArray.optString(i, "").trim().lowercase()
            if (raw.isNotEmpty()) {
                allowedExts.add(if (raw.startsWith(".")) raw else ".$raw")
            }
        }
        val recursive = call.getBoolean("recursive") ?: true

        ioExecutor.execute {
            try {
                val treeUri = Uri.parse(treeUriStr)
                // rootDocId opcional: permite escanear uma subpasta de uma árvore já autorizada
                // (configuração automática a partir da pasta ROMs/ raiz).
                val rootDocId = call.getString("rootDocId")?.takeIf { it.isNotBlank() }
                    ?: DocumentsContract.getTreeDocumentId(treeUri)
                val filesJson = JSArray()
                scanTree(treeUri, rootDocId, allowedExts, recursive, MAX_SCAN_DEPTH, filesJson)
                call.resolve(JSObject().put("files", filesJson))
            } catch (ex: SecurityException) {
                call.reject("Permissão da pasta de ROMs expirou. Selecione a pasta novamente.", ex)
            } catch (ex: Exception) {
                call.reject("Erro ao escanear diretório SAF: ${ex.message}", ex)
            }
        }
    }

    /**
     * Varre a árvore SAF com uma única consulta ao ContentResolver por diretório.
     * (DocumentFile faz uma consulta por propriedade de cada arquivo, o que é muito
     * lento em pastas com milhares de ROMs.)
     */
    private fun scanTree(
        treeUri: Uri,
        rootDocId: String,
        allowedExts: Set<String>,
        recursive: Boolean,
        maxDepth: Int,
        output: JSArray
    ) {
        val resolver = context.contentResolver
        val projection = arrayOf(
            DocumentsContract.Document.COLUMN_DOCUMENT_ID,
            DocumentsContract.Document.COLUMN_DISPLAY_NAME,
            DocumentsContract.Document.COLUMN_MIME_TYPE,
            DocumentsContract.Document.COLUMN_SIZE,
            DocumentsContract.Document.COLUMN_LAST_MODIFIED
        )

        val pending = ArrayDeque<Pair<String, Int>>()
        pending.add(rootDocId to 0)

        while (pending.isNotEmpty()) {
            val (docId, depth) = pending.removeLast()
            val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, docId)
            val cursor = resolver.query(childrenUri, projection, null, null, null) ?: continue
            try {
                while (cursor.moveToNext()) {
                    val childId = cursor.getString(0) ?: continue
                    val name = cursor.getString(1) ?: continue
                    if (name.startsWith(".")) continue
                    val mime = cursor.getString(2) ?: ""

                    if (mime == DocumentsContract.Document.MIME_TYPE_DIR) {
                        if (recursive && depth < maxDepth) pending.add(childId to depth + 1)
                        continue
                    }

                    val dotIdx = name.lastIndexOf('.')
                    val ext = if (dotIdx > 0) name.substring(dotIdx).lowercase() else ""
                    if (allowedExts.isNotEmpty() && !allowedExts.contains(ext)) continue

                    val docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, childId)
                    output.put(JSObject().apply {
                        put("fileName", name)
                        put("uri", docUri.toString())
                        put("path", documentIdToPath(childId) ?: "")
                        put("size", if (cursor.isNull(3)) 0L else cursor.getLong(3))
                        put("lastModified", if (cursor.isNull(4)) 0L else cursor.getLong(4))
                    })
                }
            } finally {
                cursor.close()
            }
        }
    }

    /**
     * Converte um documentId do provedor de armazenamento externo em caminho físico POSIX,
     * necessário para emuladores como RetroArch, DraStic e Winlator.
     * Ex: "primary:ROMs/psx/jogo.chd" -> "/storage/emulated/0/ROMs/psx/jogo.chd"
     *     "1A2B-3C4D:ROMs/jogo.iso"   -> "/storage/1A2B-3C4D/ROMs/jogo.iso"
     */
    private fun documentIdToPath(docId: String): String? {
        val split = docId.split(":", limit = 2)
        if (split.size < 2) return null
        val volume = split[0]
        val relPath = split[1]
        return when {
            volume.equals("primary", ignoreCase = true) -> "/storage/emulated/0/$relPath"
            volume.equals("raw", ignoreCase = true) -> relPath
            volume.equals("home", ignoreCase = true) -> "/storage/emulated/0/Documents/$relPath"
            else -> "/storage/$volume/$relPath"
        }
    }

    private fun resolvePhysicalPath(uri: Uri): String {
        return try {
            val docId = when {
                DocumentsContract.isDocumentUri(context, uri) -> DocumentsContract.getDocumentId(uri)
                DocumentsContract.isTreeUri(uri) -> DocumentsContract.getTreeDocumentId(uri)
                else -> return uri.path ?: uri.toString()
            }
            documentIdToPath(docId) ?: uri.path ?: uri.toString()
        } catch (_: Exception) {
            uri.path ?: uri.toString()
        }
    }

    /**
     * 4. Dispara o jogo diretamente no emulador externo via Android Intent explícita.
     */
    @PluginMethod
    fun launchGame(call: PluginCall) {
        val packageName = call.getString("packageName")?.trim().orEmpty()
        if (packageName.isEmpty()) {
            call.reject("packageName do emulador não informado.")
            return
        }

        val activityClass = call.getString("activity")?.trim().orEmpty()
        val action = call.getString("action")?.trim().orEmpty().ifEmpty { Intent.ACTION_VIEW }
        val category = call.getString("category")?.trim().orEmpty()
        val mimeType = call.getString("mimeType")?.trim().orEmpty()
        val dataUriStr = call.getString("dataUri")?.trim().orEmpty()
        val romUriStr = call.getString("romUri")?.trim().orEmpty()
        val flagsArr = call.getArray("flags") ?: JSArray()
        val extrasArr = call.getArray("extras") ?: JSArray()

        val pm = context.packageManager

        // Verifica se o pacote existe antes de disparar
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                pm.getPackageInfo(packageName, PackageManager.PackageInfoFlags.of(0))
            } else {
                @Suppress("DEPRECATION")
                pm.getPackageInfo(packageName, 0)
            }
        } catch (_: PackageManager.NameNotFoundException) {
            call.reject("Emulador '$packageName' não está instalado neste dispositivo.")
            return
        }

        // Fallback direto quando nenhuma Activity, Data URI ou Extra foi configurado (ex: JoiPlay)
        val intent: Intent = if (activityClass.isEmpty() && dataUriStr.isEmpty() && extrasArr.length() == 0) {
            pm.getLaunchIntentForPackage(packageName)
                ?: return call.reject("Não foi possível resolver a Activity principal de '$packageName'.")
        } else {
            Intent(action).apply {
                if (activityClass.isNotEmpty()) {
                    val fullClass = if (activityClass.startsWith(".")) "$packageName$activityClass" else activityClass
                    component = ComponentName(packageName, fullClass)
                } else {
                    setPackage(packageName)
                }

                if (category.isNotEmpty()) {
                    addCategory(category)
                }

                if (dataUriStr.isNotEmpty()) {
                    val parsedData = Uri.parse(dataUriStr)
                    if (mimeType.isNotEmpty()) {
                        setDataAndType(parsedData, mimeType)
                    } else {
                        data = parsedData
                    }
                } else if (mimeType.isNotEmpty()) {
                    type = mimeType
                }

                // Aplica Extras tipados (String, String[], Int, Boolean, Uri)
                for (i in 0 until extrasArr.length()) {
                    val extraObj = extrasArr.optJSONObject(i) ?: continue
                    val key = extraObj.optString("key", "").trim()
                    if (key.isEmpty()) continue
                    when (extraObj.optString("type", "string").lowercase()) {
                        "stringarray" -> {
                            val arr = extraObj.optJSONArray("value")
                            if (arr != null) {
                                val list = Array(arr.length()) { idx -> arr.optString(idx, "") }
                                putExtra(key, list)
                            }
                        }
                        "int" -> putExtra(key, extraObj.optInt("value", 0))
                        "bool", "boolean" -> putExtra(key, extraObj.optBoolean("value", false))
                        "uri" -> putExtra(key, Uri.parse(extraObj.optString("value", "")))
                        else -> putExtra(key, extraObj.optString("value", ""))
                    }
                }
            }
        }

        // Concede permissão de leitura do arquivo SAF content:// ao pacote do emulador
        if (romUriStr.startsWith("content://")) {
            val contentUri = Uri.parse(romUriStr)
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            if (intent.clipData == null) {
                intent.clipData = ClipData.newRawUri("rom", contentUri)
            }
            try {
                context.grantUriPermission(packageName, contentUri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
            } catch (_: Exception) {
                // Alguns emuladores recebem o path físico; ignora falha de grant se não aplicável
            }
        }

        // Aplica flags de task Android
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        for (i in 0 until flagsArr.length()) {
            when (flagsArr.optString(i, "").uppercase()) {
                "CLEAR_TASK" -> intent.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TASK)
                "CLEAR_TOP" -> intent.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP)
                "SINGLE_TOP" -> intent.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
                "NO_HISTORY" -> intent.addFlags(Intent.FLAG_ACTIVITY_NO_HISTORY)
            }
        }

        try {
            activity.startActivity(intent)
            call.resolve(JSObject().put("launched", true))
        } catch (ex: ActivityNotFoundException) {
            // Tenta fallback para getLaunchIntentForPackage caso a Activity informada tenha mudado de nome
            val fallback = pm.getLaunchIntentForPackage(packageName)
            if (fallback != null && startSafely(fallback)) {
                call.resolve(JSObject().put("launched", true).put("usedFallback", true))
            } else {
                call.reject("Activity '${activityClass}' não encontrada no pacote '$packageName'.")
            }
        } catch (ex: Exception) {
            call.reject("Falha ao disparar Intent para '$packageName': ${ex.message}", ex)
        }
    }

    /**
     * 5. Seletor de imagem local via SAF para capa customizada (retorna Data URL redimensionado).
     */
    @PluginMethod
    fun pickImageFile(call: PluginCall) {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "image/*"
        }
        startActivityForResult(call, intent, "handlePickImageResult")
    }

    @ActivityCallback
    private fun handlePickImageResult(call: PluginCall, result: ActivityResult) {
        if (result.resultCode != Activity.RESULT_OK || result.data?.data == null) {
            call.resolve(JSObject().put("cancelled", true))
            return
        }

        val imageUri = result.data!!.data!!
        // Capas usam 600px; papel de parede pede mais (ex: 1920) para não ficar borrado na tela cheia
        val maxDimension = (call.getInt("maxDimension") ?: MAX_COVER_DIMENSION).coerceIn(200, 2560)
        ioExecutor.execute {
            try {
                val resolver = context.contentResolver

                // 1ª passada: só as dimensões, para decodificar já reduzido (uma foto de 4000px
                // decodificada inteira ocupa ~64 MB e estoura a memória em aparelhos modestos).
                val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                resolver.openInputStream(imageUri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
                if (bounds.outWidth <= 0 || bounds.outHeight <= 0) {
                    call.reject("Arquivo selecionado não é uma imagem válida.")
                    return@execute
                }
                var sampleSize = 1
                while (maxOf(bounds.outWidth, bounds.outHeight) / (sampleSize * 2) >= maxDimension) {
                    sampleSize *= 2
                }

                val decodeOpts = BitmapFactory.Options().apply { inSampleSize = sampleSize }
                val original = resolver.openInputStream(imageUri)?.use {
                    BitmapFactory.decodeStream(it, null, decodeOpts)
                }
                if (original == null) {
                    call.reject("Não foi possível ler a imagem selecionada.")
                    return@execute
                }

                val maxDim = maxDimension.toFloat()
                val scale = minOf(1f, maxDim / maxOf(original.width, original.height))
                val resized = if (scale < 1f) {
                    Bitmap.createScaledBitmap(
                        original,
                        (original.width * scale).toInt(),
                        (original.height * scale).toInt(),
                        true
                    )
                } else {
                    original
                }

                val out = ByteArrayOutputStream()
                resized.compress(Bitmap.CompressFormat.JPEG, 84, out)
                val b64 = Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)

                call.resolve(
                    JSObject()
                        .put("cancelled", false)
                        .put("dataUrl", "data:image/jpeg;base64,$b64")
                )
            } catch (ex: Exception) {
                call.reject("Erro ao processar imagem: ${ex.message}", ex)
            }
        }
    }

    /**
     * 7. Lista as subpastas diretas de uma árvore SAF (configuração automática:
     * o usuário escolhe ROMs/ uma vez e cada subpasta psx/, snes/... vira uma plataforma).
     */
    @PluginMethod
    fun listSubfolders(call: PluginCall) {
        val treeUriStr = call.getString("treeUri")
        if (treeUriStr.isNullOrBlank()) {
            call.reject("Parâmetro treeUri é obrigatório.")
            return
        }

        ioExecutor.execute {
            try {
                val treeUri = Uri.parse(treeUriStr)
                val rootDocId = DocumentsContract.getTreeDocumentId(treeUri)
                val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, rootDocId)
                val projection = arrayOf(
                    DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                    DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                    DocumentsContract.Document.COLUMN_MIME_TYPE
                )
                val folders = JSArray()
                val cursor = context.contentResolver.query(childrenUri, projection, null, null, null)
                cursor?.use {
                    while (it.moveToNext()) {
                        val docId = it.getString(0)
                        val name = it.getString(1)
                        val mime = it.getString(2)
                        if (docId != null && name != null && !name.startsWith(".") &&
                            mime == DocumentsContract.Document.MIME_TYPE_DIR
                        ) {
                            folders.put(JSObject().put("name", name).put("documentId", docId))
                        }
                    }
                }
                call.resolve(JSObject().put("folders", folders))
            } catch (ex: SecurityException) {
                call.reject("Permissão da pasta expirou. Selecione a pasta novamente.", ex)
            } catch (ex: Exception) {
                call.reject("Erro ao listar subpastas: ${ex.message}", ex)
            }
        }
    }

    /**
     * 8. Lista os apps com ícone no launcher (jogos e apps Android), para usar o
     * RetroNexus como tela inicial. Visibilidade garantida pelo <queries> MAIN/LAUNCHER.
     */
    @PluginMethod
    fun listInstalledApps(call: PluginCall) {
        val includeIcons = call.getBoolean("includeIcons") ?: true
        val iconSize = (call.getInt("iconSize") ?: 96).coerceIn(32, 256)

        ioExecutor.execute {
            try {
                val pm = context.packageManager
                val launcherIntent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
                val activities = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    pm.queryIntentActivities(launcherIntent, PackageManager.ResolveInfoFlags.of(0))
                } else {
                    @Suppress("DEPRECATION")
                    pm.queryIntentActivities(launcherIntent, 0)
                }

                val apps = JSArray()
                val seen = mutableSetOf<String>()
                for (info in activities) {
                    val actInfo = info.activityInfo ?: continue
                    val pkg = actInfo.packageName
                    // Ignora o próprio launcher e apps com mais de uma activity de launcher repetida
                    if (pkg == context.packageName || !seen.add(pkg)) continue

                    val appInfo = actInfo.applicationInfo
                    val isGame = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                        appInfo.category == ApplicationInfo.CATEGORY_GAME
                    } else {
                        @Suppress("DEPRECATION")
                        (appInfo.flags and ApplicationInfo.FLAG_IS_GAME) != 0
                    }
                    val installTime = try {
                        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                            pm.getPackageInfo(pkg, PackageManager.PackageInfoFlags.of(0)).firstInstallTime
                        } else {
                            @Suppress("DEPRECATION")
                            pm.getPackageInfo(pkg, 0).firstInstallTime
                        }
                    } catch (_: Exception) {
                        0L
                    }

                    val app = JSObject()
                        .put("packageName", pkg)
                        .put("activity", actInfo.name)
                        .put("label", info.loadLabel(pm)?.toString() ?: pkg)
                        .put("isGame", isGame)
                        .put("isSystem", (appInfo.flags and ApplicationInfo.FLAG_SYSTEM) != 0)
                        .put("installTime", installTime)
                    if (includeIcons) {
                        try {
                            app.put("iconUrl", drawableToDataUrl(info.loadIcon(pm), iconSize))
                        } catch (_: Exception) {
                            // Ícone inválido: a UI usa a capa procedural
                        }
                    }
                    apps.put(app)
                }
                call.resolve(JSObject().put("apps", apps))
            } catch (ex: Exception) {
                call.reject("Erro ao listar apps instalados: ${ex.message}", ex)
            }
        }
    }

    /** Abre o intent de fallback sem deixar uma segunda exceção derrubar a chamada. */
    private fun startSafely(intent: Intent): Boolean {
        return try {
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            activity.startActivity(intent)
            true
        } catch (_: Exception) {
            false
        }
    }

    private fun drawableToDataUrl(drawable: Drawable, size: Int): String {
        val bitmap = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        drawable.setBounds(0, 0, size, size)
        drawable.draw(canvas)
        val out = ByteArrayOutputStream()
        bitmap.compress(Bitmap.CompressFormat.PNG, 100, out)
        bitmap.recycle()
        return "data:image/png;base64," + Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
    }

    /**
     * 9. Abre um app Android (modo launcher). Usa a activity de launcher informada,
     * com fallback para getLaunchIntentForPackage.
     */
    @PluginMethod
    fun launchApp(call: PluginCall) {
        val pkg = call.getString("packageName")?.trim().orEmpty()
        if (pkg.isEmpty()) {
            call.reject("packageName é obrigatório.")
            return
        }
        val activityName = call.getString("activity")?.trim().orEmpty()
        val pm = context.packageManager

        val intent = if (activityName.isNotEmpty()) {
            Intent(Intent.ACTION_MAIN).apply {
                addCategory(Intent.CATEGORY_LAUNCHER)
                component = ComponentName(pkg, activityName)
            }
        } else {
            pm.getLaunchIntentForPackage(pkg)
        }
        if (intent == null) {
            call.reject("O app '$pkg' não está instalado ou não pode ser aberto.")
            return
        }
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED)

        try {
            activity.startActivity(intent)
            call.resolve(JSObject().put("launched", true))
        } catch (ex: ActivityNotFoundException) {
            val fallback = pm.getLaunchIntentForPackage(pkg)
            if (fallback != null && startSafely(fallback)) {
                call.resolve(JSObject().put("launched", true).put("usedFallback", true))
            } else {
                call.reject("Não foi possível abrir '$pkg'.")
            }
        } catch (ex: Exception) {
            call.reject("Falha ao abrir '$pkg': ${ex.message}", ex)
        }
    }

    /**
     * 10. Abre a tela "Informações do app" do Android (desinstalar, limpar dados, permissões).
     */
    @PluginMethod
    fun openAppSettings(call: PluginCall) {
        val pkg = call.getString("packageName")?.trim().orEmpty()
        if (pkg.isEmpty()) {
            call.reject("packageName é obrigatório.")
            return
        }
        try {
            val intent = Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$pkg"))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            activity.startActivity(intent)
            call.resolve()
        } catch (ex: Exception) {
            call.reject("Não foi possível abrir as informações do app: ${ex.message}", ex)
        }
    }

    /**
     * 6. Salva um arquivo de texto (ex: backup JSON) onde o usuário escolher via SAF.
     * O WebView do Android ignora downloads de blob (<a download>), por isso é nativo.
     */
    @PluginMethod
    fun saveTextFile(call: PluginCall) {
        if (call.getString("content") == null) {
            call.reject("Parâmetro content é obrigatório.")
            return
        }
        val fileName = call.getString("fileName")?.takeIf { it.isNotBlank() } ?: "retronexus-backup.json"
        val mimeType = call.getString("mimeType")?.takeIf { it.isNotBlank() } ?: "application/json"

        val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = mimeType
            putExtra(Intent.EXTRA_TITLE, fileName)
        }
        startActivityForResult(call, intent, "handleSaveTextFileResult")
    }

    @ActivityCallback
    private fun handleSaveTextFileResult(call: PluginCall, result: ActivityResult) {
        val targetUri = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || targetUri == null) {
            call.resolve(JSObject().put("cancelled", true))
            return
        }

        val content = call.getString("content") ?: ""
        ioExecutor.execute {
            try {
                val stream = context.contentResolver.openOutputStream(targetUri, "wt")
                if (stream == null) {
                    call.reject("Não foi possível abrir o arquivo de destino.")
                    return@execute
                }
                stream.use { it.write(content.toByteArray(Charsets.UTF_8)) }
                call.resolve(JSObject().put("cancelled", false).put("uri", targetUri.toString()))
            } catch (ex: Exception) {
                call.reject("Erro ao salvar arquivo: ${ex.message}", ex)
            }
        }
    }
}
