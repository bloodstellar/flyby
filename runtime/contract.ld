/* Code and data have address spaces of their own, and both begin at 0. The
 * stack comes first in the data and grows down, so a contract that uses too
 * much of it stops instead of writing over its own values. */
ENTRY(_start)

PROVIDE(__stack_size = 16K);
PROVIDE(__memory_size = 64K);

MEMORY {
  CODE (rx) : ORIGIN = 0, LENGTH = 1M
  DATA (rw) : ORIGIN = 0, LENGTH = 1M
}

__stack_top = __stack_size;
PROVIDE(__global_pointer$ = __stack_top + 0x800);

SECTIONS {
  .text 0 : ALIGN(4) {
    KEEP(*(.text._start))
    *(.text .text.*)
  } > CODE

  .rodata __stack_top : ALIGN(16) { *(.srodata .srodata.* .rodata .rodata.*) } > DATA
  .data : ALIGN(16) { *(.sdata .sdata.* .data .data.*) } > DATA
  .bss (NOLOAD) : ALIGN(16) { *(.sbss .sbss.* .bss .bss.* COMMON) } > DATA

  . = ALIGN(16);
  __heap_base = .;

  thruputsyscallapiv0 0 (INFO) : { KEEP(*(thruputsyscallapiv0)) }

  /DISCARD/ : { *(.comment .eh_frame .eh_frame.* .debug_* .llvm_addrsig .riscv.attributes .note .note.*) }
}

ASSERT(__heap_base <= __memory_size, "the values of the contract leave no room")
ASSERT(__stack_size % 16 == 0 && __stack_size >= 16, "the stack needs a multiple of 16 bytes")
