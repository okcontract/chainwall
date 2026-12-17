{
  $require($subjectPolicy == {{spendPolicy}}),
  $require($subjectVault == {{safe}}),
  $require($subjectArgCount == 3),
  $require($subjectNativeValue == 0),
  $require($write({{vault}}, {{sendSelector}}, {$arg0, $arg1, $arg2}))
}
