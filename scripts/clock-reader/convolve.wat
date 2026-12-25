;; One layer of the clock reader, sixteen columns at a time.
;; Compiled into src/lib/wallClock/convolve.ts by build-convolve.mjs.
;;
;; Every tensor is channels, then rows, then columns, as 32-bit floats. Sixteen
;; columns are always written, so a row runs a little into the next one, which is
;; written after it. Leave 64 bytes free behind the output.
(module
  (memory (export "memory") 32)
  (func (export "convolve")
    (param $in i32) (param $out i32) (param $weights i32) (param $bias i32)
    (param $channels i32) (param $height i32) (param $width i32) (param $outputs i32)
    (param $kh i32) (param $kw i32) (param $relu i32)
    (local $rows i32) (local $columns i32) (local $output i32) (local $row i32) (local $column i32)
    (local $input i32) (local $ky i32) (local $kx i32) (local $w i32) (local $from i32) (local $at i32) (local $to i32)
    (local $kernels i32) (local $weight v128) (local $a v128) (local $b v128) (local $c v128) (local $d v128) (local $zero v128)
    (local.set $rows (i32.add (i32.sub (local.get $height) (local.get $kh)) (i32.const 1)))
    (local.set $columns (i32.add (i32.sub (local.get $width) (local.get $kw)) (i32.const 1)))
    (local.set $kernels (i32.shl (i32.mul (local.get $channels) (i32.mul (local.get $kh) (local.get $kw))) (i32.const 2)))
    (loop $outputs_
      (local.set $row (i32.const 0))
      (loop $rows_
        (local.set $column (i32.const 0))
        (local.set $to (i32.add (local.get $out) (i32.shl (i32.mul (i32.add (i32.mul (local.get $output) (local.get $rows)) (local.get $row)) (local.get $columns)) (i32.const 2))))
        (loop $columns_
          (local.set $a (v128.load32_splat (local.get $bias)))
          (local.set $b (local.get $a)) (local.set $c (local.get $a)) (local.set $d (local.get $a))
          (local.set $w (local.get $weights))
          (local.set $input (i32.const 0))
          (loop $inputs_
            (local.set $ky (i32.const 0))
            (loop $ky_
              (local.set $from (i32.add (local.get $in) (i32.shl (i32.add (local.get $column) (i32.mul (local.get $width)
                (i32.add (i32.mul (local.get $input) (local.get $height)) (i32.add (local.get $row) (local.get $ky))))) (i32.const 2))))
              (local.set $kx (local.get $kw))
              (loop $kx_
                (local.set $weight (v128.load32_splat (local.get $w)))
                (local.set $a (f32x4.add (local.get $a) (f32x4.mul (local.get $weight) (v128.load align=4 (local.get $from)))))
                (local.set $b (f32x4.add (local.get $b) (f32x4.mul (local.get $weight) (v128.load offset=16 align=4 (local.get $from)))))
                (local.set $c (f32x4.add (local.get $c) (f32x4.mul (local.get $weight) (v128.load offset=32 align=4 (local.get $from)))))
                (local.set $d (f32x4.add (local.get $d) (f32x4.mul (local.get $weight) (v128.load offset=48 align=4 (local.get $from)))))
                (local.set $w (i32.add (local.get $w) (i32.const 4)))
                (local.set $from (i32.add (local.get $from) (i32.const 4)))
                (br_if $kx_ (local.tee $kx (i32.sub (local.get $kx) (i32.const 1)))))
              (br_if $ky_ (i32.lt_u (local.tee $ky (i32.add (local.get $ky) (i32.const 1))) (local.get $kh))))
            (br_if $inputs_ (i32.lt_u (local.tee $input (i32.add (local.get $input) (i32.const 1))) (local.get $channels))))
          (if (local.get $relu) (then
            (local.set $a (f32x4.max (local.get $a) (local.get $zero)))
            (local.set $b (f32x4.max (local.get $b) (local.get $zero)))
            (local.set $c (f32x4.max (local.get $c) (local.get $zero)))
            (local.set $d (f32x4.max (local.get $d) (local.get $zero)))))
          (local.set $at (i32.add (local.get $to) (i32.shl (local.get $column) (i32.const 2))))
          (v128.store align=4 (local.get $at) (local.get $a))
          (v128.store offset=16 align=4 (local.get $at) (local.get $b))
          (v128.store offset=32 align=4 (local.get $at) (local.get $c))
          (v128.store offset=48 align=4 (local.get $at) (local.get $d))
          (br_if $columns_ (i32.lt_u (local.tee $column (i32.add (local.get $column) (i32.const 16))) (local.get $columns))))
        (br_if $rows_ (i32.lt_u (local.tee $row (i32.add (local.get $row) (i32.const 1))) (local.get $rows))))
      (local.set $weights (i32.add (local.get $weights) (local.get $kernels)))
      (local.set $bias (i32.add (local.get $bias) (i32.const 4)))
      (br_if $outputs_ (i32.lt_u (local.tee $output (i32.add (local.get $output) (i32.const 1))) (local.get $outputs)))))
)
