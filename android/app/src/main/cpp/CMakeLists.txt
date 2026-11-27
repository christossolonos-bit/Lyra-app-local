# Her small mind (pages-lyra, a 410M model trained to talk like Lyra) runs through llama.cpp.
# LLAMA_SRC points at a llama.cpp source folder; without it, release b12318 is fetched from GitHub once.
cmake_minimum_required(VERSION 3.22.1)
project(lyrallama C CXX)
set(CMAKE_CXX_STANDARD 17)

set(LLAMA_BUILD_COMMON OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_TESTS OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_TOOLS OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_EXAMPLES OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_SERVER OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_APP OFF CACHE BOOL "" FORCE)
set(LLAMA_OPENSSL OFF CACHE BOOL "" FORCE)
set(BUILD_SHARED_LIBS OFF CACHE BOOL "" FORCE)
set(GGML_NATIVE OFF CACHE BOOL "" FORCE)
set(GGML_OPENMP OFF CACHE BOOL "" FORCE)
set(GGML_LLAMAFILE OFF CACHE BOOL "" FORCE)
if(ANDROID_ABI STREQUAL "arm64-v8a")
    # every phone from the last several years (Galaxy A15 included) has dot-product and half-float maths
    set(GGML_CPU_ARM_ARCH "armv8.2-a+dotprod+fp16" CACHE STRING "" FORCE)
endif()

if(NOT LLAMA_SRC)
    include(FetchContent)
    FetchContent_Declare(llama URL https://github.com/ggml-org/llama.cpp/archive/refs/tags/b12318.tar.gz)
    FetchContent_MakeAvailable(llama)
else()
    add_subdirectory(${LLAMA_SRC} build-llama)
endif()

add_library(lyrallama SHARED lyra_llama.cpp)
target_link_libraries(lyrallama llama log)
