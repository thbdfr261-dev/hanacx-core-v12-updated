plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// ---- Rust companion library (offline analysis: loudness / ReplayGain, tag parsing, waveform; see docs/RUST.md) ---------------------------
// -PskipRust=true        build without it (NativeAnalysis.available == false, everything else unchanged)
// -PrequireRust=true     fail instead of silently building without it when cargo is missing (used by CI)
// default                build it when `cargo` is on PATH, otherwise warn and build without it
val rustOut: File = layout.buildDirectory.dir("rust").get().asFile
val cargoAvailable: Boolean = try { ProcessBuilder("cargo", "--version").redirectErrorStream(true).start().waitFor() == 0 } catch (e: Exception) { false }
val useRust: Boolean = when {
    project.findProperty("skipRust") == "true" -> false
    cargoAvailable -> true
    project.findProperty("requireRust") == "true" -> throw GradleException("-PrequireRust=true but cargo is not on PATH (install Rust: https://rustup.rs)")
    else -> { logger.warn("cargo not found: building HANAC-X WITHOUT the Rust companion library"); false }
}

android {
    namespace = "com.hanacx.player"
    compileSdk = 34          // BitPerfectRouter.kt needs API 34 classes

    defaultConfig {
        applicationId = "com.hanacx.player"
        minSdk = 26
        targetSdk = 34
        versionCode = 1
        versionName = "1.0.0"
        ndk { abiFilters += listOf("arm64-v8a", "armeabi-v7a", "x86_64") }
        externalNativeBuild {
            cmake {
                // Oboe prefab needs the shared STL. ANDROID_ARM_NEON: the vectorised DSP loops (simd.hpp) need NEON on armeabi-v7a (ignored elsewhere).
                arguments += listOf("-DANDROID_STL=c++_shared", "-DANDROID_ARM_NEON=TRUE")
                if (useRust) arguments += "-DHANACX_RUST_ROOT=${rustOut.absolutePath}"
            }
        }
    }
    buildFeatures { prefab = true }                         // exposes com.google.oboe:oboe to CMake (find_package(oboe))
    externalNativeBuild { cmake { path = file("src/main/cpp/CMakeLists.txt") } }
    // Release signing: values come from env vars (CI) or ~/.gradle/gradle.properties. Without them the release build is unsigned.
    fun sec(name: String) = (System.getenv(name) ?: (project.findProperty(name) as String?))?.takeIf { it.isNotBlank() }
    val ksFile = sec("HANACX_KEYSTORE")
    signingConfigs {
        if (ksFile != null) create("release") {
            storeFile = file(ksFile)
            storePassword = sec("HANACX_KEYSTORE_PASSWORD")
            keyAlias = sec("HANACX_KEY_ALIAS")
            keyPassword = sec("HANACX_KEY_PASSWORD")
        }
    }
    buildTypes {
        release {
            isMinifyEnabled = false           // JNI + WebView bridge: keep R8 off unless you add keep rules
            signingConfigs.findByName("release")?.let { signingConfig = it }
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.webkit:webkit:1.11.0")
    implementation("androidx.media:media:1.7.0")            // MediaSessionCompat + MediaStyle notification
    implementation("com.google.oboe:oboe:1.9.0")
}

// Offline web dependencies (Tailwind Play build + Lucide) -> assets/vendor.
// index.html has no CDN runtime fallback. A missing local asset fails the build before an APK with 404s can ship.
val webAssetsDir = file("src/main/assets")
val fetchVendor by tasks.registering(Exec::class) {
    val vendor = file("src/main/assets/vendor")
    onlyIf {
        project.findProperty("skipVendor") != "true" &&
            !(File(vendor, "tailwind-3.4.17.js").isFile && File(vendor, "lucide-0.454.0.min.js").isFile)
    }
    commandLine("python3", rootProject.file("tools/fetch_vendor.py").absolutePath)
}

val verifyWebAssets by tasks.registering {
    dependsOn(fetchVendor)
    inputs.file(File(webAssetsDir, "index.html"))
    doLast {
        val htmlFile = File(webAssetsDir, "index.html")
        check(htmlFile.isFile) { "Missing WebView entry point: ${htmlFile.path}" }
        val html = htmlFile.readText()
        val referencePattern = Regex("""(?:src|href)\s*=\s*["']([^"']+)["']""")
        val references = referencePattern.findAll(html)
            .map { it.groupValues[1].trim() }
            .filterNot {
                it.isBlank() || it.startsWith("#") || it.startsWith("//") ||
                    it.startsWith("http://", true) || it.startsWith("https://", true) ||
                    it.startsWith("data:", true) || it.startsWith("javascript:", true)
            }
            .map { it.substringBefore('?').substringBefore('#').removePrefix("/") }
            .filter { it.isNotBlank() }
            .distinct()
        val missing = references.filterNot { File(webAssetsDir, it).isFile }.toList()
        check(missing.isEmpty()) {
            "HANAC-X WebView assets are missing (these references would become 404s):\n" +
                missing.joinToString("\n") { " - $it" }
        }
    }
}

tasks.matching { it.name == "preBuild" }.configureEach { dependsOn(verifyWebAssets) }

// Builds <build>/rust/<abi>/libhanacx_rs.a for every ABI in abiFilters (tools/build_rust_android.sh) before CMake links it into libhanacx_jni.so.
val buildRust by tasks.registering(Exec::class) {
    onlyIf { useRust }
    val script = rootProject.file("tools/build_rust_android.sh")
    inputs.files(fileTree(rootProject.file("rust/src")), rootProject.file("rust/Cargo.toml"), rootProject.file("rust/Cargo.lock"), script)
    outputs.dir(rustOut)
    commandLine("bash", script.absolutePath, "--out", rustOut.absolutePath, "--abis", "arm64-v8a armeabi-v7a x86_64", "--api", "26")
}
// preBuild alone is not a guarantee that it runs before the CMake configure step on every AGP version, so tie the native tasks to it too
tasks.matching { it.name == "preBuild" || it.name.startsWith("configureCMake") || it.name.startsWith("generateJsonModel") || it.name.startsWith("buildCMake") }
    .configureEach { dependsOn(buildRust) }
