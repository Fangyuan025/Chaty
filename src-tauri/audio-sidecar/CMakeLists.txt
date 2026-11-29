# chaty-audio — the music-generation engine, a sidecar process around
# audio.cpp (https://github.com/0xShug0/audio.cpp).
#
# A separate process for the reasons chaty-sd is one: audio.cpp vendors its own
# ggml at its own revision, which cannot share a binary with llama.cpp's; and a
# song is minutes of GPU work that audio.cpp gives no way to interrupt, so
# stopping one is ending the process — which is also what hands every byte of
# the model back at once.
#
# Only the families Chaty drives are compiled in (AUDIOCPP_MODELS), which keeps
# the build to a fraction of the full engine's eighty.
#
# Build (see scripts/build-audio-sidecar.sh / .ps1, which stage the result where
# Tauri's externalBin expects it):
#   cmake -S src-tauri/audio-sidecar -B build -DCHATY_AUDIO_BACKEND=vulkan
#   cmake --build build --config Release --target chaty-audio
#
# Offline / local checkout of audio.cpp:
#   -DFETCHCONTENT_SOURCE_DIR_AUDIOCPP=/path/to/audio.cpp
cmake_minimum_required(VERSION 3.20)
project(chaty-audio C CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
if (NOT CMAKE_BUILD_TYPE AND NOT CMAKE_CONFIGURATION_TYPES)
    set(CMAKE_BUILD_TYPE Release CACHE STRING "Build type" FORCE)
endif()

set(CHATY_AUDIO_BACKEND "cpu" CACHE STRING "GPU backend: cpu | vulkan | metal | cuda")
set_property(CACHE CHATY_AUDIO_BACKEND PROPERTY STRINGS cpu vulkan metal cuda)

# The pinned engine. Bumping it is a deliberate act: a newer revision is what
# brings new model families, and it is also what can move the C API under us.
set(CHATY_AUDIOCPP_REPO "https://github.com/0xShug0/audio.cpp.git" CACHE STRING "")
set(CHATY_AUDIOCPP_REV "853657577f91bbee946dce8b5111be0ddd8cbe66" CACHE STRING "")
# The model families compiled in. Each one Chaty can load is listed in
# src-tauri/src/musicgen/probe.rs as well.
set(CHATY_AUDIO_MODELS "yue2,ace_step,heartmula,stable_audio,minimax_music3,midashenglm_gen,magenta_realtime_2" CACHE STRING "")

# Only the runtime: no CLI, server, tests, model manager or C API library (its
# one source file is compiled into the sidecar instead, below).
set(AUDIOCPP_MODEL_SET custom CACHE STRING "" FORCE)
set(AUDIOCPP_MODELS "${CHATY_AUDIO_MODELS}" CACHE STRING "" FORCE)
# Model specs compiled into the runtime: the sidecar ships as one file, with
# no model_specs/ folder beside it.
set(AUDIOCPP_DEPLOYMENT_BUILD ON CACHE BOOL "" FORCE)
set(AUDIOCPP_BUILD_C_API OFF CACHE BOOL "" FORCE)
set(AUDIOCPP_BUILD_NATIVE_MODEL_MANAGER OFF CACHE BOOL "" FORCE)
set(AUDIOCPP_STATIC_ESPEAK OFF CACHE BOOL "" FORCE)
set(ENGINE_BUILD_TESTS OFF CACHE BOOL "" FORCE)
set(ENGINE_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
set(ENGINE_BUILD_EXTENDED_TESTS OFF CACHE BOOL "" FORCE)
set(ENGINE_BUILD_MODEL_TESTS OFF CACHE BOOL "" FORCE)
set(ENGINE_BUILD_WARMBENCH OFF CACHE BOOL "" FORCE)
set(ENGINE_ENABLE_CPU_ALL_VARIANTS OFF CACHE BOOL "" FORCE)

# A shipped binary must not be tuned to whatever CPU built it (see chaty-sd):
# x86-64 gets a fixed AVX2 baseline, checked at startup.
set(ENGINE_ENABLE_NATIVE_CPU OFF CACHE BOOL "" FORCE)
set(GGML_NATIVE OFF CACHE BOOL "" FORCE)
if (CMAKE_SYSTEM_PROCESSOR MATCHES "^(x86_64|AMD64|amd64|x64)$")
    set(GGML_AVX ON CACHE BOOL "" FORCE)
    set(GGML_AVX2 ON CACHE BOOL "" FORCE)
    set(GGML_FMA ON CACHE BOOL "" FORCE)
    set(GGML_F16C ON CACHE BOOL "" FORCE)
    set(GGML_BMI2 ON CACHE BOOL "" FORCE)
    set(CHATY_AUDIO_NEEDS_AVX2 ON)
endif()

set(ENGINE_ENABLE_CUDA OFF CACHE BOOL "" FORCE)
set(ENGINE_ENABLE_HIP OFF CACHE BOOL "" FORCE)
set(ENGINE_ENABLE_VULKAN OFF CACHE BOOL "" FORCE)
set(ENGINE_ENABLE_METAL OFF CACHE BOOL "" FORCE)
if (CHATY_AUDIO_BACKEND STREQUAL "vulkan")
    set(ENGINE_ENABLE_VULKAN ON CACHE BOOL "" FORCE)
elseif (CHATY_AUDIO_BACKEND STREQUAL "metal")
    set(ENGINE_ENABLE_METAL ON CACHE BOOL "" FORCE)
    # Embed the Metal library in the binary so the sidecar needs no
    # default.metallib beside it inside the .app bundle.
    set(GGML_METAL_EMBED_LIBRARY ON CACHE BOOL "" FORCE)
    # Apple's clang has no OpenMP; ggml's own thread pool does the work.
    set(ENGINE_ENABLE_OPENMP OFF CACHE BOOL "" FORCE)
    set(GGML_OPENMP OFF CACHE BOOL "" FORCE)
elseif (CHATY_AUDIO_BACKEND STREQUAL "cuda")
    set(ENGINE_ENABLE_CUDA ON CACHE BOOL "" FORCE)
elseif (NOT CHATY_AUDIO_BACKEND STREQUAL "cpu")
    message(FATAL_ERROR "CHATY_AUDIO_BACKEND must be cpu, vulkan, metal or cuda (got '${CHATY_AUDIO_BACKEND}')")
endif()
# Windows too: MSVC's OpenMP runtime (vcomp140.dll) is not on a machine
# without the Visual C++ redistributable, and the installer ships no copy.
# The music families' heavy work is ggml's, whose own thread pool does it.
if (APPLE OR WIN32)
    set(ENGINE_ENABLE_OPENMP OFF CACHE BOOL "" FORCE)
    set(GGML_OPENMP OFF CACHE BOOL "" FORCE)
endif()

# What audio.cpp's own Windows build (scripts/build_windows.ps1) gives every
# target: its sources are UTF-8 (tokenizers, prompt markers), and C++
# exceptions carry the engine's errors.
if (MSVC)
    add_compile_options($<$<COMPILE_LANGUAGE:C,CXX>:/utf-8> $<$<COMPILE_LANGUAGE:CXX>:/EHsc>)
endif()

include(FetchContent)
FetchContent_Declare(audiocpp
    GIT_REPOSITORY ${CHATY_AUDIOCPP_REPO}
    GIT_TAG ${CHATY_AUDIOCPP_REV}
    # ggml and the rest are vendored in the tree; the one submodule is the
    # server's web frontends (and an ssh URL a CI runner cannot fetch).
    GIT_SUBMODULES ""
    GIT_PROGRESS ON
    # LF as committed, whatever the runner's git says: the patches below
    # apply to the files as they are in the repository.
    GIT_CONFIG core.autocrlf=false
    # The engine's own targets (CLI, server, converter) are built only when
    # something here asks for them — nothing does.
    EXCLUDE_FROM_ALL
)
FetchContent_MakeAvailable(audiocpp)

# Chaty's changes to the engine, applied to the checkout once (a checkout that
# already has them is left alone). They only add log lines: audio.cpp says
# nothing while a song is made, and these lines — a count of music tokens, a
# rendering step, a decoded tile — are what the studio's percentage is made
# from (see main.cpp, on_log_line).
#
# One patch per file, so a file that moves upstream stops only its own lines.
# A runtime pack builds from a newer audio.cpp than the pin: where the code
# around a line has drifted, a three-way apply still places it; where a file
# has moved or been rewritten, a variant for the newer audio.cpp goes beside
# the old one, named `<name>.<variant>.patch` — tried in name order, the
# first that applies is used. The plain `<name>.patch` is the pin's and sorts
# first as long as the variant's name starts after "p" (`upstream-<date>`).
# A part with no variant that applies stops the build: a pack whose
# percentage would sit still is not published.
#
# Whether a part is in already is read from the files themselves — each one
# patched includes chaty_progress.h, which audio.cpp never does. (A reverse
# three-way `git apply --check` is no test: it passes on an untouched file
# whose code has drifted, and the lines would be left out.)
find_package(Git REQUIRED)
file(GLOB CHATY_AUDIOCPP_PATCHES "${CMAKE_CURRENT_SOURCE_DIR}/patches/*.patch")
list(SORT CHATY_AUDIOCPP_PATCHES)
set(CHATY_PATCH_PARTS "")
foreach(patch IN LISTS CHATY_AUDIOCPP_PATCHES)
    get_filename_component(part "${patch}" NAME_WE)
    list(APPEND CHATY_PATCH_PARTS "${part}")
endforeach()
list(REMOVE_DUPLICATES CHATY_PATCH_PARTS)
# Parts for code audio.cpp has since taken out, with the model it ran: their
# lines go in wherever that code still is, and the part is left out once every
# file it changes is gone. A file that only moved still stops the build, so a
# part is named here only when upstream removed what it ran:
#   stable-audio-foundation-rf-dit — Stable Audio's Foundation runtime (Open
#     1.0 checkpoints), removed in audio.cpp #1432 (254d363); the studio runs
#     Stable Audio 3, whose runtime is stable-audio-rf-dit's.
set(CHATY_PATCH_PARTS_UNTIL_REMOVED stable-audio-foundation-rf-dit)
foreach(part IN LISTS CHATY_PATCH_PARTS)
    set(part_done FALSE)
    set(part_why "")
    foreach(patch IN LISTS CHATY_AUDIOCPP_PATCHES)
        get_filename_component(this_part "${patch}" NAME_WE)
        if (part_done OR NOT this_part STREQUAL part)
            continue()
        endif()
        get_filename_component(patch_name "${patch}" NAME)
        # The files the patch changes or makes.
        file(STRINGS "${patch}" plus_lines REGEX "^\\+\\+\\+ b/")
        set(targets "")
        foreach(line IN LISTS plus_lines)
            string(REGEX REPLACE "^\\+\\+\\+ b/" "" target "${line}")
            list(APPEND targets "${target}")
        endforeach()
        file(STRINGS "${patch}" new_files REGEX "^new file mode")
        set(missing "")
        set(in_already TRUE)
        foreach(target IN LISTS targets)
            set(path "${audiocpp_SOURCE_DIR}/${target}")
            if (new_files)
                # A file the patch makes: in once it exists.
                if (NOT EXISTS "${path}")
                    set(in_already FALSE)
                endif()
            elseif (NOT EXISTS "${path}")
                list(APPEND missing "${target}")
            else()
                file(STRINGS "${path}" marker REGEX "chaty_progress\\.h")
                if (NOT marker)
                    set(in_already FALSE)
                endif()
            endif()
        endforeach()
        if (missing)
            list(LENGTH missing n_missing)
            list(LENGTH targets n_targets)
            if (part IN_LIST CHATY_PATCH_PARTS_UNTIL_REMOVED AND n_missing EQUAL n_targets)
                set(part_done TRUE)
                message(STATUS "chaty-audio: left out ${part} — the code it changes is not in this audio.cpp")
                continue()
            endif()
            string(APPEND part_why "  ${patch_name}: not in this audio.cpp: ${missing}\n")
            continue()
        endif()
        if (in_already)
            set(part_done TRUE)
            continue()
        endif()
        execute_process(
            COMMAND ${GIT_EXECUTABLE} apply --ignore-whitespace --whitespace=nowarn "${patch}"
            WORKING_DIRECTORY "${audiocpp_SOURCE_DIR}"
            RESULT_VARIABLE applied ERROR_VARIABLE why)
        if (NOT applied EQUAL 0)
            execute_process(
                COMMAND ${GIT_EXECUTABLE} apply --3way --whitespace=nowarn "${patch}"
                WORKING_DIRECTORY "${audiocpp_SOURCE_DIR}"
                RESULT_VARIABLE applied ERROR_VARIABLE why)
            if (NOT applied EQUAL 0)
                # A three-way apply that conflicts leaves its markers in the
                # file: put it back as it was.
                execute_process(
                    COMMAND ${GIT_EXECUTABLE} checkout HEAD -- ${targets}
                    WORKING_DIRECTORY "${audiocpp_SOURCE_DIR}"
                    OUTPUT_QUIET ERROR_QUIET)
            endif()
        endif()
        if (applied EQUAL 0)
            set(part_done TRUE)
            message(STATUS "chaty-audio: applied ${patch_name}")
        else()
            string(APPEND part_why "  ${patch_name}:\n${why}\n")
        endif()
    endforeach()
    if (NOT part_done)
        message(FATAL_ERROR "chaty-audio: Chaty's ${part} lines do not apply to audio.cpp at ${CHATY_AUDIOCPP_REV}:\n${part_why}")
    endif()
endforeach()

set(CHATY_AUDIO_SOURCES
    main.cpp
    # The C ABI, linked in statically: the sidecar talks to the engine through
    # the same surface an embedding app would, and no libaudiocpp ships.
    ${audiocpp_SOURCE_DIR}/src/capi/audiocpp.cpp
)
if (WIN32)
    list(APPEND CHATY_AUDIO_SOURCES chaty-audio.manifest)
endif()
add_executable(chaty-audio ${CHATY_AUDIO_SOURCES})
target_include_directories(chaty-audio PRIVATE
    ${audiocpp_SOURCE_DIR}/include
    ${audiocpp_SOURCE_DIR}/external/cJSON
)
target_link_libraries(chaty-audio PRIVATE engine_runtime ggml cjson_vendor)
# The engine is built with OpenMP (except on Apple) and needs its runtime at
# the final link; its imported target is scoped to the engine's directory.
if (ENGINE_ENABLE_OPENMP)
    find_package(OpenMP REQUIRED COMPONENTS CXX)
    target_link_libraries(chaty-audio PRIVATE OpenMP::OpenMP_CXX)
endif()
target_compile_definitions(chaty-audio PRIVATE
    AUDIOCPP_VERSION_STRING="${CHATY_AUDIOCPP_REV}"
    CHATY_AUDIOCPP_REV="${CHATY_AUDIOCPP_REV}"
)
if (CHATY_AUDIO_NEEDS_AVX2)
    target_compile_definitions(chaty-audio PRIVATE CHATY_AUDIO_NEEDS_AVX2=1)
endif()
if (MSVC)
    target_compile_options(chaty-audio PRIVATE /utf-8 /EHsc)
endif()
if (APPLE)
    set_target_properties(chaty-audio PROPERTIES
        BUILD_RPATH "@executable_path"
        INSTALL_RPATH "@executable_path")
endif()
set_target_properties(chaty-audio PROPERTIES RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/bin")
