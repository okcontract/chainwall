{
  $require($subjectPolicy == {{spendPolicy}}),
  $require($subjectVault == {{safe}}),
  $require($subjectNativeValue == 0),
  $require($subjectArgCount == 3),
  $require($arg0 != 0 && $arg0 <= 0x000000000000000000000000ffffffffffffffffffffffffffffffffffffffff),
  $require($arg1 > 0)
}
