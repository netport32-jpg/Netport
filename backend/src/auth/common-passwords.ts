/**
 * Words that on their own, or with only numbers and signs around them, are among the first guesses:
 * the usual ones everywhere, and Kenyan ones. Used when the leaked-password service cannot be reached.
 */
export const COMMON_PASSWORD_WORDS: ReadonlySet<string> = new Set(
  `
  abc abcd abcde abcdef abcdefg access accessdenied accounts admin admininistrator administrator africa airtel amen andrew android angel angels apple
  april arsenal asdfgh asdfghjkl ashley august autumn baba baby babygirl barcelona baseball basketball batman billing blessed blessing blessings boss
  brian business buster butterfly cashier champion changeme changethis charlie chelsea chocolate collins company computer cookie customer customers
  daniel daughter david december default demo dennis dragon eagle eldoret emmanuel esther example facebook faiba faith family familyfirst father
  february ferrari fiber fibre flower football forever freedom friday friend friends garissa god godisgood godisgreat godislove google gormahia grace
  guest habari hakuna hakunamatata hallelujah halleluya happiness happy harambee harambeestars harley hello helloworld hope hotspot huawei hunter iloveu
  iloveyou instagram internet iphone isp ispadmin jambo james jane january jennifer jessica jesus jesuschrist jesuslovesme john jordan joseph joshua joy
  juja july june kakamega karibu kenya kenyan kericho kevin kiambu killer king kisumu kitale kitengela letmein linkedin lion liverpool lkjhgfdsa login
  love lovely loveme loveyou machakos malindi mama mamababa manager manchester manchesterunited manunited mapenzi march mary master matthew may mercedes
  mercy meru messi michael michelle microsoft mikrotik mnbvcxz mombasa monday money monkey mother mpesa mungu munguakbar mustang mylove mywifi nairobi
  naivasha nakupenda nakuru netport netportadmin network networks nicole november nyeri october office onetwothree owner pass passw passwd password
  passwords passwort paul paybill peace peter poiuytrewq pokemon praise prince princess private qazwsx qazwsxedc queen qwerty qwertyui qwertyuiop ranger
  realmadrid robert ronaldo rongai root router ruiru ruth safaricom sample samsung samuel saturday secret secure secured security september server
  service shadow simba smile soccer spiderman spring star stars starwars subaru success summer sunday sunshine superadmin superman superuser support
  sysadmin system telkom temp temporary tenda test tester testing testtest thika thomas thursday tiger toyota tplink trustno trustnoi trustnoone tuesday
  twitter ubiquiti uhuru user victor wednesday welcome whatever whatsapp wifi wifipassword windows winner winter wireless word youtube zaq zaqxsw zte
  zxcvbnm
  `
    .trim()
    .split(/\s+/),
);
