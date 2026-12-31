#!/usr/bin/env python3
"""Makes the file of a session contract, for the engine of Thruput, from one in Blood.

usage: tool/build.py names CONTRACT          write the constants of its interface
       tool/build.py build CONTRACT OUT      compile, link and pack it
"""
import hashlib
import json
import os
import pathlib
import re
import shutil
import struct
import subprocess
import sys

HOME = pathlib.Path(__file__).resolve().parent.parent
LLVM = pathlib.Path(os.environ.get("LLVM", "/opt/homebrew/opt/llvm/bin"))
LLD = os.environ.get("LLD", "ld.lld")
TARGET = ["--target=riscv32-unknown-none-elf", "-march=rv32im", "-mabi=ilp32", "-ffreestanding", "-fno-builtin"]

MEMORY = 64 * 1024
MACHINE = 0x55C53A685F0EB33D # the kind of machine that the node expects
TYPES = {"void": 0, "bool": 1, "u32": 2, "i32": 3, "u64": 4, "i64": 5, "u128": 6, "i128": 7, "address": 10, "u8": 15}
EFFECTS = {"pure": 1, "readOnly": 2, "stateChanging": 3}


def run(*command, **more):
  subprocess.run([str(part) for part in command], check=True, **more)


def major(version):
  numbers = version.split("-")[0].split(".")
  first = next((i for i, n in enumerate(numbers) if int(n)), None)
  return version if first is None else ".".join(numbers[:first + 1])


def number(*parts):
  return hashlib.sha256("::".join(parts).encode()).digest()[:8].hex()


def names(interface):
  """The constants of a contract: the numbers of its methods, of those it calls and of its errors."""
  lines = ["namespace counter", "", "// Written by tool/build.py from interface.json.", ""]
  for one in interface["interfaces"]:
    for method in one["methods"]:
      lines.append(f"const {method['name'].upper()}: u64 = 0x{number(one['name'], major(one['version']), method['name'])}")
  lines.append("")
  for name, version, method in interface["calls"]:
    lines.append(f"const {name.removeprefix('Flyby').upper()}_{method.upper()}: u64 = 0x{number(name, major(version), method)}")
  for one in interface["interfaces"]:
    if "throws" in one: lines += ["", f"const ERRORS: u64 = 0x{selector(interface, one)}"]
  return "\n".join(lines) + "\n"


def selector(interface, one):
  return number(major(one["version"]), interface["crate"], one["throws"].split("/")[1])


def retarget(text):
  """What the compiler wrote for WebAssembly, for RV32 instead. Both have 32-bit
  addresses, so only the names of the target and its few own instructions change."""
  text = re.sub(r'^target datalayout = .*$', 'target datalayout = "e-m:e-p:32:32-i64:64-n32-S128"', text, flags=re.M)
  text = re.sub(r'^target triple = .*$', 'target triple = "riscv32-unknown-none-elf"', text, flags=re.M)
  text = re.sub(r'\bthread_local(\([a-z]+\))? ', '', text)
  text = re.sub(r'call ptr @llvm\.threadlocal\.address\.p0\(ptr (@[\w.$]+)\)', r'getelementptr i8, ptr \1, i32 0', text)
  text = re.sub(r'^declare .*@llvm\.threadlocal\.address.*\n', '', text, flags=re.M)
  text = re.sub(r' "(wasm-[a-z-]+|target-features|target-cpu)"="[^"]*"', '', text)
  text = re.sub(r'^(define .*?) align 64\b', r'\1', text, flags=re.M)
  text = text.replace('@llvm.wasm.memory.size.i32(i32 immarg)', '@thruput_memory_pages(i32)')
  text = text.replace('@llvm.wasm.memory.grow.i32(i32 immarg, i32)', '@thruput_memory_grow(i32, i32)')
  text = text.replace('@llvm.wasm.memory.size.i32', '@thruput_memory_pages')
  text = text.replace('@llvm.wasm.memory.grow.i32', '@thruput_memory_grow')
  # The runtime has these on top of instructions that RV32 does not have.
  for name in ("memcpy", "memmove", "memset"):
    text = re.sub(r'^define hidden (ptr @%s\([^)]*\)) #0 \{.*?^\}\n' % name, r'', text, flags=re.M | re.S)
    if f"@{name}(" in text and not re.search(r'^declare .*@%s\(' % name, text, flags=re.M):
      last = "i32" if name == "memset" else "ptr"
      text += f"declare ptr @{name}(ptr, {last}, i32)\n"
  return text


def compile_all(contract, work):
  shutil.rmtree(work, ignore_errors=True)
  (work / "ir").mkdir(parents=True)
  run("blood", "build", f"{contract}.main", "--release", "--emit", "ir", "--target", "wasm32-unknown-unknown", "-o", work / "ir",
      cwd=HOME, env={**os.environ, "BLOOD_CPU": "-mno-simd128"})
  jobs = []
  for path in sorted((work / "ir").glob("*.ll")):
    changed = work / path.name
    changed.write_text(retarget(path.read_text()))
    jobs.append((["-x", "ir", "-Wno-override-module"], changed))
  jobs += [(["-Wall", "-Wextra"], HOME / "runtime/memory.c"), ([], HOME / "runtime/start.S")]
  running, objects = [], []
  for flags, source in jobs:
    target = work / (source.name + ".o")
    objects.append(target)
    running.append(subprocess.Popen([LLVM / "clang", *TARGET, "-Os", "-ffunction-sections", "-fdata-sections", *flags, "-c", source, "-o", target]))
  if any([one.wait() for one in running]): sys.exit("the machine code could not be made")
  return objects


def sections(elf):
  """The sections of a 32-bit ELF file that take part in the contract."""
  start, = struct.unpack_from("<I", elf, 0x20)
  size, count, at = struct.unpack_from("<HHH", elf, 0x2E)
  rows = [struct.unpack_from("<10I", elf, start + i * size) for i in range(count)]
  texts = rows[at][4]
  for name, kind, flags, address, offset, length, *_ in rows:
    end = elf.index(b"\0", texts + name)
    yield elf[texts + name:end].decode(), kind, flags, address, elf[offset:offset + length] if kind != 8 else bytes(length)


def text_xdr(text):
  data = text.encode()
  return struct.pack(">I", len(data)) + data + bytes(-len(data) % 4)


def list_xdr(items):
  return struct.pack(">I", len(items)) + b"".join(items)


def int_xdr(n):
  return struct.pack(">i", n)


def id_xdr(name):
  """A type of the contract's own: its crate, its module and its name, as in `crate/module/Name`."""
  crate, module, declared = name.split("/")
  return text_xdr(crate) + text_xdr("0.1") + text_xdr(module) + text_xdr(declared)


def type_xdr(name):
  if name in TYPES: return int_xdr(TYPES[name])
  if name.startswith("?"): return int_xdr(11) + type_xdr(name[1:])
  if name.startswith("u8<="): return int_xdr(12) + type_xdr("u8") + int_xdr(int(name[4:]))
  if name.startswith("[u8;"): return int_xdr(16) + type_xdr("u8") + int_xdr(int(name[4:-1]))
  return int_xdr(14) + id_xdr(name) + list_xdr([])


def fields_xdr(fields):
  return list_xdr([text_xdr(name) + type_xdr(of) for name, of in fields])


def definition_xdr(one):
  if "struct" in one: return int_xdr(0) + id_xdr(one["struct"]) + list_xdr([]) + fields_xdr(one["fields"])
  if "enum" in one: return int_xdr(1) + id_xdr(one["enum"]) + list_xdr([text_xdr(name) + int_xdr(value) for name, value in one["cases"]])
  cases = [text_xdr(name) + int_xdr(value) + int_xdr(1) + list_xdr([type_xdr(of) for of in holds]) for name, value, holds in one["cases"]]
  return int_xdr(2) + id_xdr(one["union"]) + list_xdr([]) + list_xdr(cases)


def describe(interface):
  """The description of the contract that tools read. It has no events of its own."""
  parts = []
  for one in interface["interfaces"]:
    throws = [bytes.fromhex(selector(interface, one)) + type_xdr(f"{interface['crate']}/{one['throws']}")] if "throws" in one else []
    methods = []
    for method in one["methods"]:
      effect = int_xdr(1) + int_xdr(EFFECTS[method["effect"]]) if "effect" in method else int_xdr(0)
      methods.append(text_xdr(method["name"]) + fields_xdr(method["args"]) + type_xdr(method.get("returns", "void")) + effect)
    parts.append(text_xdr(one["name"]) + text_xdr(one["version"]) + list_xdr(throws) + list_xdr(methods))
  return list_xdr(parts) + list_xdr([definition_xdr(one) for one in interface["types"]]) + list_xdr([])


def pack(elf, interface):
  code, version, parts = b"", None, []
  for name, kind, flags, address, data in sections(elf):
    if name == "thruputsyscallapiv0": version = struct.unpack("<II", data)
    if not flags & 2 or not data: continue
    if name == ".text":
      if address: sys.exit("the code does not begin at 0")
      code = data
    elif name in (".rodata", ".data", ".bss"):
      if address < 8 or address + len(data) > MEMORY: sys.exit(f"{name} does not fit in the memory")
      if kind != 8: parts.append((address, data))
    else: sys.exit(f"{name} has no place in a contract")
  if version is None or not code: sys.exit("this is not a contract")
  if struct.unpack_from("<I", elf, 0x18)[0]: sys.exit("the contract does not begin at 0")
  memory = bytearray(MEMORY)
  for address, data in parts: memory[address:address + len(data)] = data
  used = [i for i, byte in enumerate(memory) if byte]
  start = used[0] if used else 0
  image = bytes(memory[start:used[-1] + 1]) if used else b""
  spec = describe(interface)
  body = struct.pack(">II", 2, len(spec)) + spec + bytes(-len(spec) % 4)
  more = struct.pack(">III", 1, 1, len(body)) + body
  head = b"GHRV32A1" + struct.pack("<IIQIIIIIIII", 7, 120, MACHINE, 0, 3, *version, MEMORY, len(code), len(image), start)
  return head + hashlib.sha256(code).digest() + hashlib.sha256(image).digest() + code + image + more, len(code), len(image)


def main():
  if len(sys.argv) < 3 or sys.argv[1] not in ("names", "build"): sys.exit(__doc__)
  contract = sys.argv[2]
  interface = json.loads((HOME / contract / "interface.json").read_text())
  path = HOME / contract / "names.blood"
  if sys.argv[1] == "names": return path.write_text(names(interface))
  if path.read_text() != names(interface): sys.exit(f"{path} does not belong to its interface: run tool/build.py names {contract}")
  work = HOME / "out" / f"{contract}-parts"
  objects = compile_all(contract, work)
  elf = work / "contract.elf"
  run(LLD, "-m", "elf32lriscv", "--no-check-sections", "--gc-sections", "--no-dynamic-linker", "-static", "--strip-all",
      "-T", HOME / "runtime/contract.ld", "-o", elf, *objects)
  data, code, image = pack(elf.read_bytes(), interface)
  pathlib.Path(sys.argv[3]).write_bytes(data)
  print(f"{sys.argv[3]}: {len(data)} bytes, {code} of code and {image} of values")


main()
