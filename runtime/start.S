# Where the node enters, and how a contract asks it for something.

  .section .text._start, "ax"
  .globl _start
_start:
  .option push
  .option norelax
  la gp, __global_pointer$
  .option pop
  la sp, __stack_top
  # The method is already in a0 and a1, where the contract expects it.
  call contract
  # A contract that got its answer accepted never comes back here.
  ebreak

  # The number of the call goes first, so every argument moves up by one.
  .macro offer name, number
  .section .text.\name, "ax"
  .globl \name
\name:
  mv a7, a6
  mv a6, a5
  mv a5, a4
  mv a4, a3
  mv a3, a2
  mv a2, a1
  mv a1, a0
  li a0, \number
  ecall
  ret
  .endm

  offer thruput_sha256, 0
  offer thruput_get_msg_sender, 1
  offer thruput_get_calldata, 3
  offer thruput_invoke, 5
  offer thruput_return, 6
  offer thruput_get_returned_buffer, 7
  offer thruput_bytestring_get, 14
  offer thruput_bytestring_set, 15
  offer thruput_nonnegative_int_get, 16
  offer thruput_nonnegative_int_set_add, 17
  offer thruput_delete_object, 18
  offer thruput_set_storage_flags, 36

  # The version of the interface that the calls above belong to: 1.0.
  .section thruputsyscallapiv0, "a"
  .word 1, 0
